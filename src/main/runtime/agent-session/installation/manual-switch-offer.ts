import { beginProgress, progress, type Reason } from './manual-switch-progress'
import { trackAccountSessionMove } from '../../../telemetry/automatic-account-switch-telemetry'
import { sleepingPanes } from './manual-switch-sleeping-panes'
import { AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS } from '#shared/agent-session/lifecycle/resume/agent-session-restart-continue-timeout'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import * as accounts from '../../../providers/accounts/host-account-mutation-queue'
import { manualAccountMovesEnabled } from '../launch/structured-agent-account-route'
import { capturePick, type Batch, type Pick, type Provider } from './manual-switch-selection'
import type { discoverChats } from './manual-switch-chats'
import type { SessionMoveReply as Answer } from '#shared/agent-accounts/usage-limited-switch'
import { loadOrchestrationDbClassIfPresent } from '../../orchestration/db/orchestration-db-class'

type Request = { provider: Provider; accountId: string | null; version: 1 } & (
  | { manualSwitchId: string }
  | { offerId: string }
  | { statusId: string }
)
type Offer = {
  id: string
  keys: Map<string, string>
  left: number
  turns: Map<string, string>
  warned: boolean
  sleeping: Awaited<ReturnType<typeof sleepingPanes>>
  running?: Batch['running']
}
const lane = (p: Provider) =>
  p === 'claude'
    ? 'activeClaudeManagedAccountIdsByRuntime'
    : 'activeCodexManagedAccountIdsByRuntime'
const none = { action: 'none' } as const
type Receipt = {
  queue: accounts.HostAccountMutationQueue
  pick: Pick
  sessions: typeof discoverChats
  pressed?: Promise<string | undefined>
  owner?: string
  listing?: Promise<Answer>
  offer?: Offer
  slots: PrioritySemaphore
  remove: () => void
  expires: number
  /** Accepted, so its sessions are on their way. */
  moving?: true
  timer: NodeJS.Timeout
}
const selections = new WeakMap<Runtime, Map<Provider, Receipt>>()

export function watchSelectionReceipts(
  runtime: Runtime,
  store: object,
  sessions: typeof discoverChats
) {
  const active = new Map<Provider, Receipt>()
  const lanes = { claude: new PrioritySemaphore(2), codex: new PrioritySemaphore(2) }
  selections.set(runtime, active)
  accounts.selectionCommits.set(store, (queue, accountId, repeat, result) => {
    const { provider } = queue
    const prior = active.get(provider)
    if (repeat && prior?.moving && prior.pick.current()) {
      return
    }
    prior?.pick.controller.abort()
    if (!result || typeof result !== 'object' || !manualAccountMovesEnabled(provider)) {
      return
    }
    try {
      const pick = capturePick(runtime, provider, accountId)
      const timer = setTimeout(() => pick.controller.abort(), 300_000).unref()
      const slots = lanes[provider]
      const expires = Date.now() + 300_000
      const remove = () => {
        clearTimeout(timer)
        if (active.get(provider) === receipt) {
          active.delete(provider)
        }
      }
      const receipt: Receipt = { queue, pick, sessions, slots, timer, expires, remove }
      active.set(provider, receipt)
      pick.signal.onabort = remove
      accounts.selectionReceipts.set(result, (owner, id, limitedChat) => {
        if (id !== accountId || receipt.owner || !pick.current()) {
          return
        }
        receipt.owner = owner
        if (limitedChat && provider === 'claude') {
          receipt.pressed = movePressedChat(receipt, limitedChat).catch(() => {
            listFailed(receipt)
            return undefined
          })
        }
        return pick.manualSwitchId
      })
    } catch (error) {
      console.warn('[accounts] Cannot offer an account move', error)
    }
  })
}

async function movePressedChat(receipt: Receipt, { sessionId, turnItemId }: accounts.LimitedChat) {
  const { pick, queue } = receipt
  if (!(await queue.waitForIdle(Date.now() + 30_000)) || !pick.current()) {
    return
  }
  const batch: Batch = { rows: new Map(), pressed: sessionId }
  try {
    await receipt.sessions(pick, batch)
    const row = await batch.rows.get(sessionId)?.(true)
    return row?.limitTurn === turnItemId && pick.current() && row.run && !(await row.run())
      ? sessionId
      : undefined
  } finally {
    batch.release?.()
  }
}

type Tracking = ReturnType<typeof beginProgress>
async function execute(
  receipt: Receipt,
  batch: Batch,
  keys: Map<string, string>,
  tracking: Tracking
) {
  const { pick, slots, queue } = receipt
  await Promise.all(
    Array.from(batch.rows, async ([id, check]) => {
      let attempted = false
      const checked = (reason?: Reason) => {
        // A move that began can leave a session stopped, whatever account it now shows.
        const began = attempted && (reason === 'stopped' || reason === 'unconfirmed')
        const stayed = began || batch.stayed?.(id) !== false
        tracking.checked(!reason ? 'moved' : stayed ? reason : 'gone')
      }
      try {
        await batch.prepare?.(id)
        let idleDeadline: number | undefined
        let retried = false
        while (!pick.signal.aborted) {
          const release = await slots.acquire(0, pick.signal)
          try {
            pick.signal.throwIfAborted()
            const read = await withTimeoutResult(check(true), 30_000)
            const row = read.ok ? read.value : undefined
            if (!queue.idle()) {
              release()
              idleDeadline ??= Date.now() + 30_000
              if (!(await queue.waitForIdle(idleDeadline))) {
                return checked('account-busy')
              }
              continue
            }
            if (!pick.current()) {
              break
            }
            if (!retried && (!read.ok || row?.wait)) {
              retried = true
              release()
              if (row?.wait && !(await withTimeoutResult(row.wait(), 155_000)).ok) {
                return checked('busy')
              }
              continue
            }
            if (!read.ok) {
              return checked('read-failed')
            }
            if (!row || row.key !== keys.get(id)) {
              break
            }
            if (!row.run) {
              return checked('busy')
            }
            attempted = true
            const result = await withTimeoutResult(
              row.run(),
              AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS + 30_000
            )
            checked(result.ok ? result.value : 'unconfirmed')
            return
          } finally {
            release()
          }
        }
        checked('changed')
      } catch {
        checked(attempted ? 'unconfirmed' : pick.signal.aborted ? 'changed' : 'read-failed')
      }
    })
  )
}

async function inspect(receipt: Receipt, previous?: Offer, admitted?: Tracking) {
  const { pick, sessions, queue } = receipt
  const { runtime } = pick
  const batch: Batch = { rows: new Map(), asked: previous?.turns, warned: previous?.warned }
  try {
    const pending = queue.movesFinished
    if (!admitted && pending) {
      await withTimeoutResult(pending, 30_000)
    }
    pick.signal.throwIfAborted()
    if (!runtime.parts.orchestration.openedDb) {
      await loadOrchestrationDbClassIfPresent({})
      runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
    }
    if (!(await pick.credentials()) || !pick.current()) {
      return none
    }
    const pressed = await receipt.pressed
    await sessions(pick, batch, previous?.keys)
    if (pressed) {
      batch.rows.delete(pressed)
    }
    if (admitted && previous) {
      await queue.runMoves(() => execute(receipt, batch, previous.keys, admitted), pick.running)
      return none
    }
    const keys = new Map<string, string>()
    const turns = new Map<string, string>()
    let [liveCount, workingCount] = [0, 0]
    let left = previous?.left ?? batch.unavailable ?? 0
    let unread = 0
    for (const [id, check] of batch.rows) {
      pick.signal.throwIfAborted()
      const read = await withTimeoutResult(check(), 30_000)
      const row = read.ok && read.value
      unread += Number(!read.ok)
      if (!previous && !row && pick.provider === 'claude' && batch.stayed?.(id)) {
        left++
      }
      if (row && (!previous || previous.keys.get(id) === row.key)) {
        keys.set(id, row.key)
        if (row.turn) {
          turns.set(id, row.turn)
        }
        liveCount += Number(row.live)
        workingCount += Number(row.live && !!row.turn && !row.waitsForPerson)
      }
    }
    if (unread && pick.current()) {
      listFailed(receipt, unread)
    }
    const sleeping = await sleepingPanes(pick, previous?.sleeping, keys)
    if ((!keys.size && !sleeping.size) || !pick.current()) {
      return none
    }
    trackAccountSessionMove({
      provider: pick.provider,
      stage: 'asked',
      offered: keys.size + sleeping.size + left
    })
    const offerId = randomUUID()
    receipt.offer = {
      left,
      sleeping,
      id: offerId,
      keys,
      turns,
      warned: workingCount > 0,
      running: liveCount ? undefined : batch.running
    }
    receipt.timer.refresh()
    receipt.expires = Date.now() + 300_000
    const live = { liveCount, workingCount }
    const counts = { count: keys.size + sleeping.size, ...live, ...batch.counts?.(keys) }
    return { action: 'offer', offerId, accountLabel: pick.accountLabel, ...counts } as const
  } finally {
    batch.release?.()
    if (!receipt.offer && !previous) {
      receipt.listing = undefined
    }
  }
}

/** `unread`: sessions the question leaves out; 0 when the whole list failed. A newer pick ends a
 *  listing too, which is no failure. */
function listFailed({ pick }: Receipt, unread = 0) {
  if (!pick.signal.aborted) {
    trackAccountSessionMove({ provider: pick.provider, stage: 'list_failed', unread })
  }
  return none
}

export async function manualSwitch(
  runtime: Runtime,
  owner: string | undefined,
  params: Request
): Promise<Answer> {
  if ('statusId' in params) {
    return progress(runtime, owner, params, params.statusId)
  }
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
      ? (receipt.listing ??= inspect(receipt).catch(() => listFailed(receipt)))
      : none
  }
  const offer = receipt.offer
  if (!offer || offer.id !== params.offerId) {
    return none
  }
  receipt.offer = undefined
  if (offer.running?.(offer.keys)) {
    return (receipt.listing = inspect(receipt, offer)
      .catch(() => listFailed(receipt))
      .finally(() => {
        receipt.offer ??= offer
      }))
  }
  const store = runtime.parts.host.requireStore()
  const key = lane(params.provider)
  const selected = store.getSettings()[key]
  if (selected?.hostPick?.keep && selected.host === params.accountId) {
    if (!store.updateSettings) {
      return none
    }
    const hostPick = { id: params.accountId, by: 'person' as const }
    store.updateSettings({ [key]: { ...selected, hostPick } })
  }
  clearTimeout(receipt.timer)
  receipt.expires = 0
  receipt.moving = true
  const tracking = beginProgress(
    runtime,
    owner,
    params,
    offer.id,
    offer.keys.size + offer.sleeping.size + offer.left
  )
  for (let i = 0; i < offer.left; i++) {
    tracking.checked('not-moved')
  }
  for (const save of offer.sleeping.values()) {
    tracking.checked(save() ? 'moved' : 'changed')
  }
  void Promise.resolve()
    .then(() => inspect(receipt, offer, tracking))
    .catch((error) => console.warn('[accounts] Session move failed', error))
    .finally(() => {
      tracking.finish()
      receipt.remove()
    })
  return { action: 'admitted' }
}
