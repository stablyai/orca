import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import {
  readSavedUsageLimitSweepCut,
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { sameAccountHome } from './structured-agent-session-usage-limit-relaunch'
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
import { takeDeferredSwitchCuts } from './structured-agent-session-switch-eligibility'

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
  const FAILURE_SKIP_MS = 60_000
  const skipped = new Map<AutomaticSwitchProvider, { stamp: string; until: number }>()
  const inFlightAdapters = new Set<AutomaticSwitchAdapter>()
  const deferredByAdapter = new Map<AutomaticSwitchAdapter, Set<string>>()
  const notes = createAutomaticSwitchNoteWriter(host, (id) => isUsageLimitChatOpen(store, id), warn)
  const verdicts = createAccountSwitchVerdicts(context, reobserveTurnEnd, warn, readLoadedCut)
  const begin = (
    isMovedBySwitch: (id: string, cut: HostUsageLimitCut) => boolean,
    scopedSessionIds?: ReadonlySet<string>,
    onDeferredWake?: (ids: ReadonlySet<string>) => void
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
    const isCurrentFor = (
      { id, record, cut }: AutomaticAccountSwitchCut,
      acquireCommit?: { id: string; signal?: AbortSignal }
    ) => {
      const live = record ? store.getRecord(id) : null
      return (
        record !== undefined &&
        active() &&
        !verdicts.cancelling(id, cut) &&
        !acquireCommit?.signal?.aborted &&
        live !== null &&
        live.provider === record.provider &&
        live.location.executionHostId === record.location.executionHostId &&
        live.location.workspaceId === record.location.workspaceId &&
        live.location.wslDistro === record.location.wslDistro &&
        live.lease?.runtimeFence === record.lease?.runtimeFence &&
        live.launchedAccount?.fence === record.launchedAccount?.fence &&
        live.launchedAccount?.accountId === record.launchedAccount?.accountId &&
        (live.launchedAccount?.accountHome === record.launchedAccount?.accountHome ||
          (live.launchedAccount?.accountHome !== undefined &&
            record.launchedAccount?.accountHome !== undefined &&
            sameAccountHome(
              live.launchedAccount.accountHome,
              record.launchedAccount.accountHome
            ))) &&
        sameAccountHome(live.accountHome, record.accountHome) &&
        live.launchDirectory === record.launchDirectory &&
        isDeepStrictEqual(live.providerHandleChain, record.providerHandleChain) &&
        live.options?.model === record.options?.model &&
        isUsageLimitChatOpen(store, id) &&
        !cancelsCut(live.usageLimitContinueCancel, cut) &&
        !auto?.isSupersededRun?.(
          id,
          cut.turnEndedAt,
          acquireCommit?.id === id ? 'refresh' : undefined
        ) &&
        !auto?.isWorkspaceAsleep(live.location.workspaceId, live.location.executionHostId)
      )
    }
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
          const stamp = `${currentAfter}|${adapter.stateKey(now)}|${candidates
            .map((c, i) =>
              c.onward ? `${candidateKeys[i]}:onward:${c.onward.accountId}` : candidateKeys[i]
            )
            .join(',')}`
          const record = (m?: Extract<typeof result, AutomaticAccountSwitchCut>) =>
            verdicts.recordCandidates(candidates, m, isMovedBySwitch, processedKeys, released)
          const prior = skipped.get(provider)
          if (prior && prior.stamp === stamp && now < prior.until) {
            record()
            return
          }
          if (!adapter.idle() || inFlightAdapters.has(adapter)) {
            candidateKeys.forEach((key) => deferredKeys.add(key))
            if (inFlightAdapters.has(adapter)) {
              const queued = deferredByAdapter.get(adapter) ?? new Set<string>()
              candidates.forEach((c) => queued.add(c.id))
              deferredByAdapter.set(adapter, queued)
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
                const sameSignedOut = trigger.onward
                  ? read.signedOut?.at === trigger.onward.signedOutAt
                  : !read.signedOut
                const currentCut =
                  sameSignedOut &&
                  read.chain === 0 &&
                  read.turnEndedAt === trigger.cut.turnEndedAt &&
                  usageLimitContinueIdentity(read) === usageLimitContinueIdentity(trigger.cut)
                return currentCut ? await run() : undefined
              } finally {
                guard?.end()
                acquireCommit = undefined
              }
            })
          let failed = false
          let result: Awaited<ReturnType<AutomaticSwitchAdapter['switch']>>
          inFlightAdapters.add(adapter)
          try {
            result = await adapter
              .switch({ provider, hostId: store.hostId, cuts: candidates, isCurrent, commitAtCut })
              .catch((error) => {
                failed = true
                warn(error)
                return undefined
              })
            const moved = result && !('reasons' in result) ? result : undefined
            const decided = takeDeferredSwitchCuts(result, candidates, candidateKeys, deferredKeys)
            trackChatAccountSwitchAttempt(provider, store.hostId, decided, result, failed)
            const canNote = (cut: AutomaticAccountSwitchCut) =>
              cut.cut.turnEndedAt > adapter.after() && isCurrent(cut)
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
              record(moved)
              if (active() && (moved.skippedReasons?.length || moved.movedFrom)) {
                await notes.writeResult(moved, adapter.label, canNote)
              }
            } else {
              if (wroteReasons && adapter.idle() && (failed || adapter.after() === currentAfter)) {
                skipped.set(provider, {
                  stamp,
                  until: now + (failed ? FAILURE_SKIP_MS : UNCHANGED_SKIP_MS)
                })
              }
              verdicts.recordCandidates(
                decided,
                undefined,
                isMovedBySwitch,
                processedKeys,
                released
              )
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
    clear: () => {
      deferredByAdapter.clear()
      skipped.clear()
      verdicts.clear()
    },
    begin,
    reconcileWaiting
  }
}
