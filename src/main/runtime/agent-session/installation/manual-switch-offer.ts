import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import {
  selectionCommits,
  selectionReceipts
} from '../../../providers/accounts/host-account-mutation-queue'
import { manualAccountMovesEnabled } from '../launch/structured-agent-account-route'
import { capturePick, type Batch, type Pick, type Provider } from './manual-switch-selection'
import type { discoverChats } from './manual-switch-chats'
import { loadOrchestrationDbClassIfPresent } from '../../orchestration/db/orchestration-db-class'

type Request = { provider: Provider; accountId: string | null; version: 1 } & (
  | { manualSwitchId: string }
  | { offerId: string }
)
type Answer = Awaited<ReturnType<typeof inspect>> | { action: 'admitted' }
type Offer = { id: string; keys: Map<string, string>; running?: Batch['running'] }
const runner = () => ({ slots: new PrioritySemaphore(2), moves: new Set<Promise<unknown>>() })
const none = { action: 'none' } as const
type Receipt = {
  pick: Pick
  sessions: typeof discoverChats
  owner?: string
  listing?: Promise<Answer>
  offer?: Offer
  lane: ReturnType<typeof runner>
  remove: () => void
  expires: number
  timer: NodeJS.Timeout
}
const selections = new WeakMap<Runtime, Map<Provider, Receipt>>()

export function watchSelectionReceipts(
  runtime: Runtime,
  store: object,
  sessions: typeof discoverChats
) {
  const active = new Map<Provider, Receipt>()
  const lanes = { claude: runner(), codex: runner() }
  selections.set(runtime, active)
  selectionCommits.set(store, (provider, accountId, repeat, result) => {
    const prior = active.get(provider)
    if (repeat && prior?.pick.current()) {
      return
    }
    prior?.pick.controller.abort()
    if (!result || !manualAccountMovesEnabled(provider)) {
      return
    }
    try {
      const pick = capturePick(runtime, provider, accountId, repeat)
      const timer = setTimeout(() => pick.controller.abort(), 300_000).unref()
      const lane = lanes[provider]
      const expires = Date.now() + 300_000
      const remove = () => {
        clearTimeout(timer)
        if (active.get(provider) === receipt) {
          active.delete(provider)
        }
      }
      const receipt: Receipt = { pick, sessions, lane, timer, expires, remove }
      active.set(provider, receipt)
      pick.signal.onabort = remove
      selectionReceipts.set(result, (owner, id) => {
        if (id !== accountId || receipt.owner || !pick.current()) {
          return
        }
        receipt.owner = owner
        return pick.manualSwitchId
      })
    } catch (error) {
      console.warn('[accounts] Cannot offer an account move', error)
    }
  })
}

async function execute(receipt: Receipt, batch: Batch, keys: Map<string, string>) {
  const { pick, lane } = receipt
  await Promise.allSettled(
    Array.from(batch.rows, async ([id, check]) => {
      await batch.prepare?.(id)
      for (const retry of [false, true]) {
        const release = await lane.slots.acquire(0, pick.signal)
        try {
          const row = pick.current() && (await check(true).catch(() => null))
          if (!retry && (row === null || (row && row.wait))) {
            release()
            await row?.wait?.()
            continue
          }
          if (row && row.run && row.key === keys.get(id) && pick.current()) {
            const move = row.run()
            lane.moves.add(move)
            const result = await move.finally(() => lane.moves.delete(move))
            console.info('[accounts] Session move result', result)
          }
          return
        } finally {
          release()
        }
      }
    })
  )
}

async function inspect(receipt: Receipt, previous?: Offer, admitted = false) {
  const { pick, sessions, lane } = receipt
  const { runtime } = pick
  const batch: Batch = { rows: new Map() }
  try {
    if (!admitted && lane.moves.size) {
      await withTimeoutResult(Promise.allSettled(lane.moves), 30_000)
    }
    pick.signal.throwIfAborted()
    if (!runtime.parts.orchestration.openedDb) {
      await loadOrchestrationDbClassIfPresent({})
      runtime.getExistingOrchestrationDbForReceipts()
    }
    if (!(await pick.credentials()) || !pick.current()) {
      return none
    }
    await sessions(pick, batch, previous?.keys)
    if (admitted && previous) {
      await execute(receipt, batch, previous.keys)
      return none
    }
    const keys = new Map<string, string>()
    let liveCount = 0
    for (const [id, check] of batch.rows) {
      pick.signal.throwIfAborted()
      const row = await check()
      if (row && (!previous || previous.keys.get(id) === row.key)) {
        keys.set(id, row.key)
        liveCount += Number(row.live)
      }
    }
    if (!keys.size || !pick.current()) {
      return none
    }
    const offerId = randomUUID()
    receipt.offer = { id: offerId, keys, running: liveCount ? undefined : batch.running }
    receipt.timer.refresh()
    receipt.expires = Date.now() + 300_000
    const counts = { count: keys.size, liveCount, ...batch.counts?.(keys) }
    return { action: 'offer', offerId, accountLabel: pick.accountLabel, ...counts } as const
  } finally {
    batch.release?.()
    if (!receipt.offer && !previous) {
      receipt.listing = undefined
    }
  }
}

export async function manualSwitch(
  runtime: Runtime,
  owner: string | undefined,
  params: Request
): Promise<Answer> {
  const receipt = selections.get(runtime)?.get(params.provider)
  if (
    !owner ||
    !receipt ||
    Date.now() >= receipt.expires ||
    receipt.owner !== owner ||
    receipt.pick.accountId !== params.accountId ||
    !receipt.pick.current()
  ) {
    return none
  }
  if ('manualSwitchId' in params) {
    return receipt.pick.manualSwitchId === params.manualSwitchId
      ? (receipt.listing ??= inspect(receipt).catch(() => none))
      : none
  }
  const offer = receipt.offer
  if (!offer || offer.id !== params.offerId) {
    return none
  }
  receipt.offer = undefined
  if (offer.running?.(offer.keys)) {
    return (receipt.listing = inspect(receipt, offer)
      .catch(() => none)
      .finally(() => {
        receipt.offer ??= offer
      }))
  }
  if (params.provider === 'claude') {
    const store = runtime.requireStore()
    const selected = store.getSettings().activeClaudeManagedAccountIdsByRuntime
    if (selected?.hostPick?.keep && selected.host === params.accountId) {
      if (!store.updateSettings) {
        return none
      }
      const hostPick = { id: params.accountId, by: 'person' as const }
      store.updateSettings({ activeClaudeManagedAccountIdsByRuntime: { ...selected, hostPick } })
    }
  }
  clearTimeout(receipt.timer)
  receipt.expires = 0
  void Promise.resolve()
    .then(() => inspect(receipt, offer, true))
    .catch((error) => console.warn('[accounts] Session move failed', error))
    .finally(receipt.remove)
  return { action: 'admitted' }
}
