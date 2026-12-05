# Prompt: build Diviso (formerly Split) on QDay Aevum (paste everything below the line into Claude)

---

You are my senior engineer. Build **Diviso**, a production-quality USDC-style payment splitter, on **QDay Aevum testnet**. Build the whole thing from this prompt: smart contracts, tests, a web app, a keeper bot, an ERC-8004 agent integration, and docs. Work in phases. Stop at each **CHECKPOINT** and show me what you did before continuing.

**Naming:** the product is called **Diviso**. Use "Diviso" everywhere: the app name, page titles, logo, repo name, package names, docs, README and submission text. Don't call it "Split" anywhere user-facing. The contracts are `DivisoDistributor` and `DivisoScheduler`, and the keeper agent is "Diviso Keeper". Design a new simple "D" logomark for it.

I'm a beginner, so explain each step I have to do myself (wallet, faucet, deploying, env vars, hosting) as numbered click-by-click instructions.

## 0. Ground rules (never break these)

1. **Never fabricate.** Don't invent addresses, chain IDs, tx hashes, test results, screenshots or "it works" claims. If you didn't run it or read it, say so.
2. **Never fake onchain activity.** Every demo transaction must be real, on Aevum testnet (chain 44005), signed by my wallet or by the keeper wallet I set up.
3. **Never ask me to paste a private key into chat.** Keys live only in a local `.env` (gitignored) or in GitHub Actions secrets. Never print or log them.
4. **Testnet only.** This build targets Aevum testnet. Don't add any mainnet config unless I ask.
5. **Verify network facts.** Check every chain fact against the official sources in section 1 before you hardcode it. If something there differs from this prompt, tell me and use the official value.
6. **Judging counts activity on Aevum.** Every contract, payment, transfer and agent action must happen on Aevum testnet. Nothing settles on another chain.
7. **Don't touch Arc.** No Arc Studio, no Arc CLI, no Arc chain. This is a fresh build for Aevum.

## 1. Network facts (from the official `qday-io/aevum-starter-kit`; re-verify)

| | |
|---|---|
| Chain | QDay Aevum Testnet |
| Chain ID | `44005` (`0xABE5`) |
| RPC | `https://rpc-test.qday.info` (HTTPS only, **no WebSocket**: poll, never `watchContractEvent` over WS) |
| Explorer | `https://explorer-test.qday.info` |
| Native gas token | tQDAY, 18 decimals, about 1 gwei gas price |
| Faucet | `https://faucet.qday.info`, plus QDay Discord `/faucet <address>` (1 tQDAY + 5 tUSD8) |
| Stablecoin | **tUSD8** `0x456569838f1d43009A91ebA4263147Afd7233483`, **6 decimals**, USDC-style FiatTokenV2: EIP-2612 `permit` and EIP-3009 `transferWithAuthorization` / `receiveWithAuthorization`; EIP-712 domain `name: "tUSD8"`, `version: "2"` |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` |
| Docs | `https://community.qday.io/guide/` · starter kit: `https://github.com/qday-io/aevum-starter-kit` · rules: the Aevum Builder Challenge page on DoraHacks (its rules win over everything here) |

**Hard platform constraints. Design around them from the start:**
- **EVM version is Shanghai.** Set `evm_version = "shanghai"` in `foundry.toml`, and Hardhat/viem to match. Don't use Cancun opcodes (no `MCOPY`, `TSTORE`/`TLOAD`, blobs). Don't use OpenZeppelin `*Transient` contracts such as `ReentrancyGuardTransient`; use the classic `ReentrancyGuard`. Add a CI check that fails the build if the bytecode contains Cancun opcodes, like the starter kit's `check-shanghai`.
- **Use legacy (type 0) transactions** in scripts and the keeper: `--legacy` for `forge script`, `type: "legacy"` in viem.
- **`eth_getLogs` is capped at 1,000 blocks per call.** All history reading must be chunked at 1,000 blocks or less, newest first, with low concurrency and retries. Prefer contract view functions (counters plus getters) over log scans wherever possible.
- **Explorer verification may not work yet.** Try the Blockscout verify command, and if it fails, document that honestly. Don't claim the contract is verified.
- **Local testing:** `anvil --hardfork shanghai`. The starter kit's fork runs on chain `440050` at `127.0.0.1:8555`; that's local only.

You may start from the starter kit, since boilerplate is allowed. If you do, keep its MIT license notice and add "Based on Aevum Starter Kit (MIT, PQA Labs)" to the README.

## 2. What Diviso does

Diviso lets teams, DAOs, freelancers and businesses pay many people in tUSD8 with **one transparent onchain transaction**, either now or automatically on a schedule (salaries, bills, retainers).

- **Pay now:** add recipients and percentages, approve the exact total once (or sign a permit), and one transaction pays everyone at once. Either everyone is paid or nobody is.
- **Schedule:** deposit once into an escrow contract, pick a date and time and a repeat interval. A keeper agent releases each payment when it's due, without anyone clicking. Anyone can trigger a due payment as a backup. The payer can cancel and get the unpaid remainder back.
- **Agent trust (ERC-8004):** the keeper bot is a registered ERC-8004 agent with an onchain identity. Each payment it executes is recorded and builds onchain reputation, so payers can see who runs their payroll and how reliable it is.

## 3. Smart contracts (Solidity ^0.8.24 or later that compiles for Shanghai, OpenZeppelin 5.x, Foundry)

### 3.1 `DivisoDistributor`: instant, atomic, non-custodial
- `constructor(address token_)`: reverts if `token_` has no code. `token` is immutable (tUSD8).
- `distribute(string name, address[] recipients, uint16[] bps, uint256 totalAmount) returns (uint256 id)`
  - Checks: 1 to `MAX_RECIPIENTS` (50) recipients, `recipients.length == bps.length`, every bps greater than 0, bps sum exactly 10,000, no zero address, no duplicates, no recipient equal to the token or the contract, name 1 to 64 bytes, `totalAmount` greater than 0.
  - Math: `amount_i = totalAmount * bps_i / 10000`, and **the remainder goes to the last recipient**, so the amounts sum exactly to `totalAmount`. Use a pure `previewAmounts` with the same math.
  - Pull from `msg.sender` straight to each recipient with `SafeERC20.safeTransferFrom`. The contract **never holds funds** between transactions.
  - Emit `Distributed(uint256 indexed id, address indexed payer, bytes32 indexed nameHash, string name, uint256 totalAmount, address[] recipients, uint16[] bps, uint256[] amounts)`.
  - Keep `distributionCount()` and store a minimal record per id: payer, total, block and timestamp. This lets the app read history without scanning logs.
- `distributeWithPermit(..., uint256 deadline, uint8 v, bytes32 r, bytes32 s)` uses tUSD8's EIP-2612 permit for the exact total, giving a **one-signature + one-tx** flow. Wrap `permit` in try/catch: if the allowance is already enough, carry on, which guards against permit front-running.
- `nonReentrant`, custom errors, full NatSpec, no owner, no admin, no upgradeability, no fees.
- Document the known USDC-style risk: if any recipient is blocklisted, the whole distribution reverts.

### 3.2 `DivisoScheduler`: escrowed scheduled and recurring payments
- `createSchedule(string name, address[] recipients, uint16[] bps, uint96 amountPerPayment, uint64[] dueTimes) returns (uint256 id)`
  - Validation is the same as DivisoDistributor's. `dueTimes` has 1 to `MAX_PAYMENTS` (24) entries, is strictly increasing, and the first is at least `block.timestamp`.
  - Pulls the **total deposit** (`amountPerPayment * dueTimes.length`) into the contract, and also supports `createScheduleWithPermit`.
  - Emits `ScheduleCreated(id, payer, name, recipients, bps, amountPerPayment, dueTimes)`.
- `execute(uint256 id)` is **permissionless**. It pays the next due payment (one per call) using the same bps and remainder math, increments `paidCount`, and emits `ScheduledPaymentExecuted(id, executor, index, dueTime, amounts)`. It reverts if nothing is due, the schedule is cancelled, or the schedule is complete.
- `cancel(uint256 id)` can only be called by the payer. It refunds the unpaid remainder and emits `ScheduleCancelled(id, refund)`. Document the cancel/execute race when a payment is already due; that's permissionless by design.
- Views: `scheduleCount()`, `getSchedule(id)` (one struct with everything the UI needs), `isDue(id)`, `nextDueTime(id)`, `remainingDeposit(id)`, `previewAmounts`.
- If you hit stack-too-deep, use structs or `via_ir` for **this contract only** (Foundry `compilation_restrictions`). Never change `DivisoDistributor`'s compiler settings.

### 3.3 ERC-8004 integration (this is the "QDay infrastructure / ERC-8004" evidence)
1. **Find the registries first.** Look on Aevum for deployed ERC-8004 **Identity** and **Reputation** registries: QDay docs and Discord, DoraHacks rules, and `https://github.com/erc-8004/erc-8004-contracts`. **Ask me** before assuming anything.
2. If none are deployed on Aevum, deploy the official reference **IdentityRegistry** and **ReputationRegistry** from `erc-8004/erc-8004-contracts`, unmodified. Make them Shanghai-compatible, respect their license, and record their addresses and deploy txs. The **Validation Registry** is still being revised upstream: treat it as optional and say so.
3. **Register the keeper as an agent.** Mint its ERC-8004 identity (ERC-721 `agentId`) with a registration JSON. Include its name ("Diviso Keeper"), a description, the endpoint/service it runs, and the keeper wallet address as the agent wallet, following the spec's registration file format. Host the JSON in the app at `/.well-known/` or `public/agents/diviso-keeper.json`.
4. **Reputation.** After each successful `execute`, the schedule's payer can leave feedback in the app (a rating and an optional tag like "on-time"), which calls `giveFeedback` on the Reputation Registry for the keeper's `agentId`. Don't auto-generate fake feedback: only real payers, via real transactions.
5. **UI.** Show "Executed by Diviso Keeper · ERC-8004 agent #<id>" on scheduled payouts, with a link to the agent's identity on the explorer and its feedback count and average read from the chain.
6. Write `docs/ERC8004.md`: registry addresses, the agentId, the registration JSON, the tx hashes of registration and the first real feedback, and exactly what's onchain versus off-chain.

### 3.4 Tests (Foundry; all must really pass, and paste the real summary)
- **Unit tests:** every validation revert, the remainder math, the events, zero-balance invariants for DivisoDistributor, permit paths (including permit front-run and expired permit), schedule lifecycle (create, execute each, complete), cancel refund math, execute when not due, double execute, cancel by non-payer, executor permissionlessness, and that `MAX_RECIPIENTS` and `MAX_PAYMENTS` hold under the gas limit (measure and report gas).
- **Fuzz tests:** bps vectors summing to 10,000 and amounts up to 2^96. The amounts always sum to the total and nobody gets more than their share plus the remainder.
- **Invariant tests:** DivisoScheduler's balance equals the sum of remaining deposits.
- Use a mock token **with permit**, kept in `test/` only. Also add a fork test against real tUSD8 on a Shanghai fork if the RPC allows it.
- Run **Slither**, fix or document every Medium/High finding, and write `docs/SECURITY.md` with the threat model and findings.

**CHECKPOINT 1:** contracts, test output, gas table, Slither summary.

## 4. Web app (Vite + React 18 + TypeScript + Tailwind + wagmi v2 + viem v2 + ConnectKit or RainbowKit)

- Define the Aevum chain with viem `defineChain` using the section 1 values. Set legacy tx type for writes, and pass `chain` explicitly on every write.
- **Config is env-driven:** `VITE_CHAIN_ID`, `VITE_RPC_URL`, `VITE_TOKEN_ADDRESS`, `VITE_DIVISO_DISTRIBUTOR_ADDRESS`, `VITE_DIVISO_DISTRIBUTOR_DEPLOY_BLOCK`, `VITE_DIVISO_SCHEDULER_ADDRESS`, `VITE_DIVISO_SCHEDULER_DEPLOY_BLOCK`, `VITE_ERC8004_IDENTITY`, `VITE_ERC8004_REPUTATION`, `VITE_KEEPER_AGENT_ID`. Validate them at startup, and show a clear "not configured" screen if any are missing or invalid. Never crash.
- **Exact bigint math** for every amount (6 decimals). Parse user input with `parseUnits`, never floats. Put the shared allocation math in `src/lib/allocation.ts` and make it match the contract exactly, with tests.
- **Pages:**
  1. **Landing:** hero ("Pay everyone. In one move."), how it works, a live example, the trust points (non-custodial, atomic, ERC-8004 keeper).
  2. **Dashboard:** tUSD8 balance, tQDAY gas balance with a faucet link when low, network badge, your recent distributions, upcoming scheduled payments.
  3. **Create:** a "Pay now" / "Schedule" toggle.
     - Pay now: **Editor** (name, total, recipients with labels, percentages, an "Even split" button, live exact amounts, validation errors), then **Review** (every address and exact amount, network, gas estimate, an irreversibility checkbox), then **Approve** (exact amount only, never unlimited; or one-click **Permit**), then **Distribute**, then **Receipt**.
     - Schedule: the same editor, then a date/time picker in **local timezone** (show it), repeat (one-off / weekly / every 2 weeks / monthly with end-of-month clamping), a payment-count preview list and the total deposit. Then review, approve or permit the exact deposit, create, and land on the schedule page.
  4. **Receipt `/d/:id`:** block, time, payer, per-recipient amounts, explorer links, share button.
  5. **Schedule `/s/:id`:** recipients, payment timeline (paid, due or upcoming, with tx links and the executor's agent identity), a "Pay now" button anyone can use when a payment is due, cancel for the payer, and **rate the keeper** (ERC-8004 feedback) after a payment.
  6. **Schedules:** your schedules grouped as due, upcoming, completed and cancelled.
  7. **Activity:** instant and scheduled payouts merged and sorted by block, read from contract views first and chunked logs (1,000 blocks or less) second.
  8. **Recipients:** saved contacts and teams in localStorage, with JSON export and import.
  9. **How it works:** the approval model, rounding, limits, the keeper, ERC-8004, risks.
  10. **Agent `/agent`:** the keeper's ERC-8004 identity, registration JSON, wallet, executed-payment count and reputation.
  11. **Deploy `/deploy`:** deploy both contracts from the connected wallet with embedded bytecode. Show the bytecode keccak256 hash, the constructor argument (tUSD8 address), the network and a gas estimate. After deploying, read back `token()`, the counters and the code, and print the `.env` lines to copy.
- **UX quality:** a wrong-network banner with "Switch to Aevum" (`wallet_addEthereumChain`), human-readable decoded revert errors, receipt timeouts with retry, honest RPC-error states (never show an empty list as "no activity" when the read failed), and mobile layout.
- **Visual design:** light, warm, premium. Use one wine/maroon brand colour (#641532) on soft off-white, rounded cards, Inter or Manrope, and the "D" logomark.
- **Tests:** vitest for allocation math, schedule date math (monthly clamp, DST), validation, config parsing, the chunked log reader, and that the embedded bytecode keccak matches the compiled artifact. Also lint, typecheck and build must be clean.

**CHECKPOINT 2:** the app running locally against Anvil (Shanghai) with the full flow working end-to-end. Show me how to run it.

## 5. Keeper bot (the ERC-8004 agent)

- `scripts/keeper.ts` with Bun + viem. Each run:
  1. checks `eth_chainId == 44005`;
  2. lists schedules via `scheduleCount()` / `isDue(id)` with Multicall3;
  3. for each due one, simulates then sends `execute` as a **legacy tx**;
  4. waits for the receipt, logs `Executed schedule #id: tx … (block …)`, and exits 0 when nothing is due.

  Never log the key. Redact errors.
- Signs as the keeper wallet whose address is the ERC-8004 agent wallet.
- Runs on **GitHub Actions**: `workflow_dispatch` with a `dry_run` input, plus `cron */5` as a backup, `concurrency: keeper`, a 4-minute timeout, and **installs only `scripts/`** (a tiny package.json with viem) so each run takes seconds. GitHub cron is unreliable, so document triggering `workflow_dispatch` every minute from **cron-job.org** with a fine-grained PAT (Actions read and write, this repo only).
- Env: `KEEPER_PRIVATE_KEY` (secret), `RPC_URL` (optional secret), `DIVISO_SCHEDULER_ADDRESS` (variable).
- `docs/KEEPER.md`: setup for a beginner (create the keeper wallet, fund it with tQDAY from the faucet, add secrets and variables, set up cron-job.org, read the logs).

## 6. Deployment and proof (I sign everything)

1. Walk me through it:
   - add Aevum to my wallet;
   - get tQDAY and tUSD8 from the faucet or Discord;
   - deploy both contracts from `/deploy` in my browser, or with `forge script --legacy` using a key in my local `.env`. Ask me which.
2. ERC-8004: confirm or deploy the registries (section 3.3), then register the keeper agent from the keeper wallet.
3. **Real proof on Aevum testnet.** I'll do these and give you the hashes:
   - (a) a "Pay now" split to 3 or more recipients;
   - (b) the same with Permit;
   - (c) a schedule due a few minutes ahead, **released by the keeper with no click**;
   - (d) one ERC-8004 feedback for the keeper from the payer.
4. Write a read-only `scripts/verify-txs.ts` and a GitHub workflow with `hashes` and `contracts` inputs. It fetches each receipt from the Aevum RPC, decodes the events, checks that the deployed runtime code matches the compiled artifact (only immutables may differ), finds each contract's deploy block and tx, and prints everything. Use it to verify every hash I give you **before** writing it into the docs.
5. Host on **Vercel**: a `vercel.json` with an SPA rewrite and `frame-ancestors 'none'`, plus a list of the env vars to set.

**CHECKPOINT 3:** the verified table of addresses, deploy txs and proof txs, with explorer links.

## 7. Docs and submission package

- `README.md`: what Diviso is, the problem, how it works, the features, the architecture diagram (mermaid), a **QDay/Aevum integration** section (tUSD8, permit, ERC-8004 registries and agentId, Multicall3, chunked logs, Shanghai), contract addresses with explorer links, proof txs, the live URL, how to run, how to test, and license and credits.
- `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/DEPLOYMENT.md`, `docs/KEEPER.md`, `docs/ERC8004.md`, `docs/TESTNET_PROOF.md` (verified hashes only), `docs/REQUIREMENTS.md` (each challenge requirement mapped to evidence, with status), `docs/DEMO_SCRIPT.md` (a 3–5 minute video plan that shows each piece of evidence), `docs/SUBMISSION.md` (the DoraHacks text: a short pitch, a long description with Problem / How it works / Key features / Tech stack / Aevum integration / ERC-8004, the addresses, one example tx with an explorer link, and the repo and demo links).
- The submission must include the challenge's required evidence: contract addresses on chain 44005 with explorer links, a link to the exact deployed commit, several tx hashes showing the app working, and a demo video or live URL. Re-read the DoraHacks rules and add anything else they require.

## 8. How to work

- Before you write code, restate the network facts and constraints you'll rely on, quoting where each came from, and list anything unverified.
- Work in small commits with clear messages, and keep `.env` and keys out of git.
- After every phase, run lint, typecheck, unit tests, `forge test` and the build, and paste the real results. If something fails, fix it or tell me exactly what and why.
- When anything needs my action (wallet, faucet, signing, secrets, hosting), stop and give me exact steps, then wait.
- If anything in this prompt conflicts with the official Aevum or QDay docs or the DoraHacks rules, follow the official source and tell me what changed.

Start with **Phase 0**: confirm the network facts from the official sources, check for ERC-8004 registries on Aevum, and propose the repo structure. Then wait for my go-ahead.
