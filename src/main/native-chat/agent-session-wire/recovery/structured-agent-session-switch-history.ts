import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import { SWITCH_LOCAL_OP_TIMEOUT_MS } from '../../../providers/accounts/automatic-switch-onward'
import {
  switchFreeIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import type { createAccountSwitchVerdicts } from './structured-agent-session-switch-verdicts'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { createAutomaticSwitchNoteWriter } from '../structured-agent-session-orca-note'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

/** One batch per adapter: agents that share an account pool (OpenCode and OpenCode 2) map to one
 *  adapter, so their cuts are decided together and one limit can't rotate past another's choice. */
export function switchBatches(
  adapters: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>,
  cuts: ReadonlyMap<AutomaticSwitchProvider, readonly AutomaticAccountSwitchCut[]>
) {
  const batches = new Map<AutomaticSwitchAdapter, AutomaticAccountSwitchCut[]>()
  for (const [key, adapter] of adapters) {
    batches.set(adapter, [...(batches.get(adapter) ?? []), ...(cuts.get(key) ?? [])])
  }
  return [...batches].map(([adapter, list]) => ({
    provider: adapter.provider,
    adapter,
    cuts: list
  }))
}

type Check = {
  settled?: Promise<boolean | void>
  key: string
  state: 'pending' | 'allowed' | 'blocked'
  until: number
}
type Wake = (ids: ReadonlySet<string>) => void

export function createHistoryCheck(
  deps: StructuredAgentSessionHostDeps,
  notes: ReturnType<typeof createAutomaticSwitchNoteWriter>,
  verdicts: ReturnType<typeof createAccountSwitchVerdicts>,
  now: () => number,
  warn: (error: unknown) => void
) {
  const { store, usageLimitAutoContinue: auto } = deps
  const checks = new Map<string, Check>()
  const permits = new Map<AutomaticSwitchAdapter, PrioritySemaphore>()
  const keyFor = (entry: AutomaticAccountSwitchCut, adapter: AutomaticSwitchAdapter) =>
    JSON.stringify([
      switchFreeIdentity(entry.cut),
      entry.cut.fence,
      entry.record?.lease?.runtimeFence,
      entry.record?.launchedAccount?.fence,
      entry.record?.providerHandleChain,
      adapter.after(),
      entry.record?.accountHome,
      entry.record?.launchDirectory,
      adapter.historyTarget ? adapter.historyTarget() : auto?.accountWitness?.(adapter.provider)
    ])
  const check = (
    entry: AutomaticAccountSwitchCut,
    current: () => boolean,
    wake?: Wake,
    onAllowed?: () => Promise<void>
  ) => {
    const { id, record, cut } = entry
    const adapter = record && auto?.automaticSwitchAdapters?.get(record.provider)
    if (!adapter?.canFollow) {
      return true
    }
    if (!adapter.idle() || !current()) {
      return false
    }
    const key = keyFor(entry, adapter)
    const prior = checks.get(id)
    if (prior?.key === key && now() < prior.until) {
      return prior.state === 'allowed'
    }
    // Queued reads share the same deadline. Completed chats wake independently.
    const deadline = now() + SWITCH_LOCAL_OP_TIMEOUT_MS
    const pool = permits.get(adapter) ?? new PrioritySemaphore(8)
    permits.set(adapter, pool)
    const state: Check = { key, state: 'pending', until: Infinity }
    checks.set(id, state)
    const valid = () =>
      checks.get(id) === state && current() && adapter.idle() && keyFor(entry, adapter) === key
    const settle = async (): Promise<boolean> => {
      const release = await pool.acquire(0)
      let allowed: boolean
      try {
        const remaining = deadline - now()
        if (remaining <= 0 || !valid()) {
          return false
        }
        allowed = await adapter.canFollow!(entry, valid, remaining).catch(() => false)
      } finally {
        release()
      }
      if (!valid()) {
        return false
      }
      state.state = allowed ? 'allowed' : 'blocked'
      state.until = now() + (allowed ? 15_000 : 300_000)
      if (allowed) {
        await onAllowed?.()
        if (valid()) {
          wake?.(new Set([id]))
          return true
        }
      } else {
        await notes.writeResult(
          { reasons: [{ cut: entry, reason: 'history-cannot-move' }] },
          adapter.label,
          valid
        )
        if (valid()) {
          await verdicts.releaseSwitched(id, cut)
        }
      }
      return false
    }
    state.settled = settle()
      .catch(warn)
      .finally(() => {
        if (state.state === 'pending' && checks.get(id) === state) {
          checks.delete(id)
          if (current() && keyFor(entry, adapter) !== key) {
            wake?.(new Set([id]))
          }
        }
      })
    return false
  }
  const admit = (id: string, cut: HostUsageLimitCut, wake?: Wake) => {
    const record = store.getRecord(id)
    if (!record || cut.turnEndedAt === undefined) {
      return false
    }
    const current = () => {
      const live = store.getRecord(id)
      return (
        !!live &&
        live.lease?.runtimeFence === record.lease?.runtimeFence &&
        JSON.stringify(live.providerHandleChain) === JSON.stringify(record.providerHandleChain) &&
        live.launchedAccount?.fence === record.launchedAccount?.fence &&
        isUsageLimitChatOpen(store, id) &&
        !verdicts.cancelling(id, cut) &&
        !cancelsCut(live.usageLimitContinueCancel, cut) &&
        !auto?.isSupersededRun?.(id, cut.turnEndedAt) &&
        !auto?.isWorkspaceAsleep(live.location.workspaceId)
      )
    }
    return check(
      { id, cut: { ...cut, turnEndedAt: cut.turnEndedAt }, record, home: record.accountHome },
      current,
      wake
    )
  }
  return {
    async confirmExhaustion(
      result: AutomaticAccountSwitchResult | undefined,
      current: (c: AutomaticAccountSwitchCut) => boolean
    ) {
      if (!result) {
        return
      }
      const reasons = 'reasons' in result ? result.reasons : result.skippedReasons
      if (!reasons?.some((r) => r.cut.blockedFollowTarget)) {
        return result
      }
      const allowed = await Promise.all(
        reasons.map(async ({ cut, reason }) => {
          if (!cut.blockedFollowTarget || reason !== 'all-cooling-down') {
            return true
          }
          const adapter = cut.record && auto?.automaticSwitchAdapters?.get(cut.record.provider)
          const valid = () => current(cut) && adapter?.historyTarget?.() === cut.blockedFollowTarget
          if (!adapter?.canFollow || !valid()) {
            return false
          }
          if (check(cut, valid)) {
            return true
          }
          const state = checks.get(cut.id)
          await state?.settled
          return state?.state === 'allowed' && state === checks.get(cut.id) && valid()
        })
      )
      const confirmed = reasons.filter((_, i) => allowed[i])
      return 'reasons' in result
        ? { ...result, reasons: confirmed }
        : { ...result, skippedReasons: confirmed }
    },
    blocked(id: string, cut: HostUsageLimitCut) {
      const prior = checks.get(id)
      if (!prior || prior.state !== 'blocked' || now() >= prior.until) {
        return false
      }
      const record = store.getRecord(id)
      const adapter = record && auto?.automaticSwitchAdapters?.get(record.provider)
      return (
        !!record &&
        !!adapter &&
        cut.turnEndedAt !== undefined &&
        prior.key ===
          keyFor(
            { id, record, cut: { ...cut, turnEndedAt: cut.turnEndedAt }, home: record.accountHome },
            adapter
          )
      )
    },
    selected(
      moved: Extract<AutomaticAccountSwitchResult, AutomaticAccountSwitchCut>,
      list: readonly AutomaticAccountSwitchCut[],
      adapter: AutomaticSwitchAdapter,
      canNote: (c: AutomaticAccountSwitchCut) => boolean,
      wake?: Wake
    ) {
      for (const c of list) {
        check(
          c,
          () => canNote(c),
          wake,
          moved.movedFrom
            ? async () => {
                await notes.writeResult({ ...moved, handled: [c] }, adapter.label, canNote)
              }
            : undefined
        )
      }
    },
    admit,
    // The explicit wake owns approval only until its scoped passes return.
    async retryManualWhenAllowed(id: string, retry: string[]) {
      const check = checks.get(id)
      if (check?.state === 'pending' && (await check.settled)) {
        retry.push(id)
      }
    },
    forget: (id: string) => checks.delete(id),
    clear: () => checks.clear(),
    retain: (shown: ReadonlySet<string>) =>
      checks.forEach((_, id) => {
        if (!shown.has(id)) {
          checks.delete(id)
        }
      })
  }
}
