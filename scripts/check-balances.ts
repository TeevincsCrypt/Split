/**
 * Read-only: is any USDC sitting in Split's contracts? For Arc mainnet and testnet it prints the
 * USDC balance of SplitDistributor, ScheduledSplit and the keeper bot wallet, then every schedule's
 * payer, progress and remaining deposit. Sends no transactions and uses no keys.
 */
import { createPublicClient, http, fallback, erc20Abi, formatUnits, type Address } from 'viem'
import { SCHEDULED_SPLIT_ABI_JSON as SS_ABI } from '../src/abi/ScheduledSplitArtifact'

const USDC: Address = '0x3600000000000000000000000000000000000000'
const BOT: Address = '0xfA625C5a0964D189b6EF32D436A54d59f634c6a5'
const NETS = [
  { name: 'MAINNET', rpcs: ['https://rpc.blockdaemon.mainnet.arc.io', 'https://rpc.mainnet.arc.io', 'https://rpc.quicknode.mainnet.arc.io'],
    sd: '0xb836ee72cddf83ab7df09db97f6f09507f46ff8f', ss: '0x32ef22b2848c2161a075a2bfd4a74a3db3e362fb' },
  { name: 'TESTNET', rpcs: ['https://rpc.testnet.arc.io'],
    sd: '0x43a159af83f4c836940e2e74c8a29ae677c39498', ss: '0xf43192c85c5888c7b01fe7257efb80f6de2e17d6' },
] as const
const usd = (v: bigint) => `${formatUnits(v, 6)} USDC`

for (const n of NETS) {
  console.log(`\n##### ${n.name}`)
  try {
    const c = createPublicClient({ transport: fallback(n.rpcs.map((u) => http(u, { timeout: 20_000, retryCount: 1 }))) })
    console.log(`chainId ${await c.getChainId()}  block ${await c.getBlockNumber()}`)
    const bal = (a: Address) => c.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [a] })
    console.log(`SplitDistributor ${n.sd} holds ${usd(await bal(n.sd))}`)
    console.log(`ScheduledSplit   ${n.ss} holds ${usd(await bal(n.ss))}`)
    console.log(`Keeper bot       ${BOT} holds ${usd(await bal(BOT))}`)
    const count = (await c.readContract({ address: n.ss, abi: SS_ABI, functionName: 'scheduleCount' })) as bigint
    console.log(`scheduleCount ${count}`)
    let sum = 0n
    for (let id = 1n; id <= count; id++) {
      const s = (await c.readContract({ address: n.ss, abi: SS_ABI, functionName: 'getSchedule', args: [id] })) as
        { payer: Address; amountPerPayment: bigint; dueTimes: readonly bigint[]; executed: number; cancelled: boolean; name: string }
      const rem = (await c.readContract({ address: n.ss, abi: SS_ABI, functionName: 'remainingDeposit', args: [id] })) as bigint
      sum += rem
      const state = s.cancelled ? 'cancelled' : s.executed >= s.dueTimes.length ? 'completed' : 'ACTIVE'
      const next = !s.cancelled && s.executed < s.dueTimes.length ? `  next due ${new Date(Number(s.dueTimes[s.executed]) * 1000).toISOString()}` : ''
      console.log(`  #${id} "${s.name}" payer ${s.payer}  ${s.executed}/${s.dueTimes.length} paid  ${state}  remaining ${usd(rem)}${next}`)
    }
    console.log(`total remaining deposits ${usd(sum)}`)
  } catch (e) { console.log(`FAILED ${(e as Error).message.split('\n')[0]}`) }
}
