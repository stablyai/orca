import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import {
  readSavedUsageLimitSweepCut,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { createAutomaticSwitchNoteWriter } from '../structured-agent-session-orca-note'
import {
  createAccountSwitchVerdicts,
  eligibleAccountSwitchCut
} from './structured-agent-session-switch-verdicts'

import { trackChatAccountSwitchAttempt } from '../../../telemetry/automatic-account-switch-telemetry'
import {
  createMutationWaiters,
  exhaustedCuts,
  matchesSwitchCut,
  createSwitchCutGuard,
  switchDecision,
  takeDeferredSwitchCuts
} from './structured-agent-session-switch-eligibility'

import { createHistoryCheck, switchBatches } from './structured-agent-session-switch-history'
export { switchBatches }

export function createAccountSwitchController(
  context: StructuredAgentSessionMutationContext,
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>,
  reobserveTurnEnd: (id: string) => void | Promise<void>
) {
  const { store, usageLimitAutoContinue: auto, logger, journalDatabase } = context.deps
  const warn = (error: unknown) =>
    logger.warn('automatic account switch failed', { scope: 'usage-limit-continue', error })
  // Skip re-probing unchanged cuts across 10s sweeps until state changes or backoff elapses.
  const UNCHANGED_SKIP_MS = 300_000

  const skipped = new Map<AutomaticSwitchProvider, { stamp: string; until: number }>()
  const inFlightAdapters = new Set<AutomaticSwitchAdapter>()
  const deferredByAdapter = new Map<AutomaticSwitchAdapter, Set<string>>()
  const notes = createAutomaticSwitchNoteWriter(host, (id) => isUsageLimitChatOpen(store, id), warn)
  const verdicts = createAccountSwitchVerdicts(context, reobserveTurnEnd, warn, readLoadedCut)
  const waiting = createMutationWaiters(warn, verdicts.active)
  const history = createHistoryCheck(context.deps, notes, verdicts, context.now, warn)
  const begin = (
    isMovedBySwitch: (id: string, cut: HostUsageLimitCut) => boolean,
    scopedSessionIds?: ReadonlySet<string>,
    onDeferredWake?: (ids: ReadonlySet<string>) => void,
    usable?: (id: string, cut: HostUsageLimitCut) => boolean,
    onSchedule?: (entry: AutomaticAccountSwitchCut, at?: number) => void
  ) => {
    const active = verdicts.active
    const fallback = () =>
      verdicts.hasPending()
        ? {
            collect: () => {},
            apply: () =>
              verdicts.releasePending(scopedSessionIds).then(() => ({
                movedAny: false,
                movedProviders: new Set<AutomaticSwitchProvider>()
              }))
          }
        : undefined
    const adapters = auto?.automaticSwitchAdapters
    if (!adapters?.size || !active()) {
      return fallback()
    }
    const after = new Map<AutomaticSwitchProvider, number>()
    for (const [provider, adapter] of adapters) {
      const floor = adapter.after()
      if (Number.isFinite(floor)) {
        after.set(provider, floor)
      }
    }
    if (!after.size) {
      return fallback()
    }
    const pendingAtStart = verdicts.snapshotPending()
    const cuts = new Map<AutomaticSwitchProvider, AutomaticAccountSwitchCut[]>()
    const isCurrentFor = createSwitchCutGuard(context.deps, verdicts)
    return {
      collect: (id: string, cut: HostUsageLimitCut) => {
        const entry = eligibleAccountSwitchCut(
          context.deps,
          id,
          cut,
          active(),
          verdicts.cancelling,
          after
        )
        if (entry?.record && isCurrentFor(entry)) {
          const list = cuts.get(entry.record.provider) ?? []
          list.push(entry)
          cuts.set(entry.record.provider, list)
        }
      },
      apply: async () => {
        await notes.flush(active)
        const released = new Set<string>()
        const deferredKeys = new Set<string>()
        const processedKeys = new Set<string>()
        const movedProviders = new Set<AutomaticSwitchProvider>()
        let movedAny = false
        const runBatch = async ({
          provider,
          adapter,
          cuts: batch
        }: ReturnType<typeof switchBatches>[number]) => {
          let acquireCommit: { id: string; signal?: AbortSignal } | undefined
          const isCurrent = (entry: AutomaticAccountSwitchCut) => isCurrentFor(entry, acquireCommit)
          const currentAfter = adapter.after()
          const candidates = batch.filter(
            (candidate) => candidate.cut.turnEndedAt > currentAfter && isCurrent(candidate)
          )
          if (!candidates.length || !active()) {
            if (!scopedSessionIds) {
              skipped.delete(provider)
            }
            return
          }
          const candidateKeys = candidates.map((c) => automaticSwitchCutIdentity(c.id, c.cut))
          const now = context.now()
          const { target, follows, initialFollow, stamp, cuts } = switchDecision(
            adapter,
            candidates,
            candidateKeys,
            now,
            currentAfter,
            auto?.isEnabled() ? usable : undefined
          )
          const prior = skipped.get(provider)
          if (prior && prior.stamp === stamp && now < prior.until) {
            verdicts.recordCandidates(
              candidates,
              undefined,
              isMovedBySwitch,
              processedKeys,
              released
            )
            return
          }
          if (!adapter.idle() || inFlightAdapters.has(adapter)) {
            candidateKeys.forEach((key) => deferredKeys.add(key))
            if (inFlightAdapters.has(adapter)) {
              const queued = deferredByAdapter.get(adapter) ?? new Set<string>()
              candidates.forEach((c) => queued.add(c.id))
              deferredByAdapter.set(adapter, queued)
            } else {
              waiting.defer(adapter, candidates, onDeferredWake)
            }
            return
          }
          const commitAtCut = <T>(trigger: AutomaticAccountSwitchCut, run: () => Promise<T>) =>
            context.serialize(trigger.id, async () => {
              const guard = adapter.holdsAcquire
                ? context.acquireAborts.begin(trigger.id)
                : undefined
              acquireCommit = { id: trigger.id, signal: guard?.signal }
              try {
                const read = await (context.sessions.has(trigger.id)
                  ? readLoadedCut(trigger.id)
                  : readSavedUsageLimitSweepCut(journalDatabase, trigger.id))
                if (!read || read.fence !== trigger.cut.fence || !isCurrent(trigger)) {
                  return undefined
                }
                return matchesSwitchCut(read, trigger, adapter) ? await run() : undefined
              } finally {
                guard?.end()
                acquireCommit = undefined
              }
            })
          let failed = false
          inFlightAdapters.add(adapter)
          try {
            const proposed = await adapter
              .switch({ provider, hostId: store.hostId, cuts, isCurrent, commitAtCut })
              .catch((error) => {
                failed = true
                warn(error)
                return undefined
              })
            const result = await history.confirmExhaustion(proposed, isCurrent)
            const moved = result && !('reasons' in result) ? result : undefined
            const decided = takeDeferredSwitchCuts(result, candidates, candidateKeys, deferredKeys)
            if (result && 'reasons' in result && result.settled) {
              waiting.defer(adapter, candidates, onDeferredWake, result.settled)
            }
            trackChatAccountSwitchAttempt(provider, store.hostId, decided, result, failed)
            const canNote = (cut: AutomaticAccountSwitchCut) =>
              cut.cut.turnEndedAt > adapter.after() && isCurrent(cut)
            const handled = new Set(moved?.handled?.map((c) => c.id) ?? (moved ? [moved.id] : []))
            const remaining = decided.filter((c) => !handled.has(c.id))
            const exhausted = exhaustedCuts(result)
            const changed = target !== adapter.historyTarget?.()
            const retry = remaining.filter(
              (c) =>
                (changed || (initialFollow.has(c) && !follows(c))) &&
                !(moved && exhausted(c)) &&
                canNote(c)
            )
            if (retry.length) {
              retry.forEach((c) => deferredKeys.add(automaticSwitchCutIdentity(c.id, c.cut)))
              onDeferredWake?.(new Set(retry.map((c) => c.id)))
            }
            const follow = changed ? [] : remaining.filter((c) => follows(c) && canNote(c))
            if (follow.length) {
              verdicts.recordCandidates(follow, undefined, () => true, processedKeys, released)
              history.selected(follow[0]!, follow, adapter, canNote, onDeferredWake)
              skipped.delete(provider)
            }
            const pending = new Set([...retry, ...follow])
            const stays = remaining.filter((c) => !pending.has(c))
            const recovered = result && 'reasons' in result ? result.recovered : undefined
            for (const entry of stays) {
              if (entry.cut.quota && canNote(entry)) {
                onSchedule?.(entry, recovered?.get(entry))
              }
            }
            const wroteReasons =
              result && 'reasons' in result && active()
                ? await notes.writeResult(result, adapter.label, canNote)
                : true
            if (moved) {
              const movedList = moved.handled?.length ? moved.handled : [moved]
              if (movedList.some((c) => !verdicts.wasSwitched(c.id, c.cut))) {
                movedAny = true
                adapters.forEach((reg, key) => reg === adapter && movedProviders.add(key))
              }
              skipped.delete(provider)
              verdicts.recordCandidates(movedList, moved, isMovedBySwitch, processedKeys, released)
              if (adapter.canFollow) {
                history.selected(moved, movedList, adapter, canNote, onDeferredWake)
              } else if (active() && (moved.skippedReasons?.length || moved.movedFrom)) {
                await notes.writeResult(moved, adapter.label, canNote)
              }
            } else if (
              !follow.length &&
              !deferredKeys.size &&
              wroteReasons &&
              adapter.idle() &&
              (failed || adapter.after() === currentAfter)
            ) {
              skipped.set(provider, {
                stamp,
                until: now + (failed ? 60_000 : UNCHANGED_SKIP_MS)
              })
            }
            verdicts.recordCandidates(stays, undefined, isMovedBySwitch, processedKeys, released)
            if (adapter.historyTarget && adapter.idle()) {
              for (const entry of stays) {
                if (exhausted(entry) && canNote(entry)) {
                  verdicts.rememberExhaustion(entry, adapter.label)
                }
              }
            }
          } finally {
            inFlightAdapters.delete(adapter)
            const queued = deferredByAdapter.get(adapter)
            deferredByAdapter.delete(adapter)
            if (queued?.size && active()) {
              onDeferredWake?.(queued)
            }
          }
        }
        await Promise.all(switchBatches(adapters, cuts).map(runBatch))
        await verdicts.reconcilePass(pendingAtStart, processedKeys, deferredKeys, released, {
          scopedSessionIds
        })
        return { movedAny, movedProviders }
      }
    }
  }
  const reconcileWaiting = async (id: string, cut: HostUsageLimitCut) => {
    const record = store.getRecord(id)
    const adapter = record && auto?.automaticSwitchAdapters?.get(record.provider)
    const journal = context.sessions.get(id)?.journal
    if (adapter && journal && cut.turnEndedAt !== undefined && cut.turnEndedAt <= adapter.after()) {
      await notes.dismissWaiting(id, cut, adapter.label, journal)
    }
  }
  return {
    ...verdicts,
    history,
    retain: (shown: ReadonlySet<string>) => {
      verdicts.retain(shown)
      history.retain(shown)
    },

    clear: () => {
      waiting.clear()
      deferredByAdapter.clear()
      history.clear()
      skipped.clear()
      verdicts.clear()
    },
    begin,
    reconcileWaiting
  }
}
