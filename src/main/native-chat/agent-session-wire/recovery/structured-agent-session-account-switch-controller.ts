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
import { modelFallbackBlocked } from '../../../providers/accounts/automatic-switch-onward'
import { sameAccountHome } from './structured-agent-session-usage-limit-relaunch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchStop,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { createAutomaticSwitchNoteWriter } from '../structured-agent-session-orca-note'
import {
  createAccountSwitchVerdicts,
  eligibleAccountSwitchCut
} from './structured-agent-session-switch-verdicts'

import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  switchRuntimeCurrent,
  switchVerdictCutKey,
  takeDeferredSwitchCuts
} from './structured-agent-session-switch-eligibility'

/** One batch per adapter: agents that share an account pool (OpenCode and OpenCode 2) map to one
 *  adapter, so their cuts are decided together and one limit can't rotate past another's choice. */
function switchBatches(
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
  const FAILURE_STOPS = new Set<AutomaticSwitchStop>([
    'timeout',
    'switch_failed',
    'could-not-check'
  ])
  type Report = ReturnType<AutomaticSwitchLimitReachedDeduper['batch']>
  const skipped = new Map<
    AutomaticSwitchProvider,
    { stamp: string; until: number; report: Report }
  >()
  const limits = new AutomaticSwitchLimitReachedDeduper()
  const verdicts = createAccountSwitchVerdicts(context, reobserveTurnEnd, warn, readLoadedCut)
  const notes = createAutomaticSwitchNoteWriter(host, (id) => isUsageLimitChatOpen(store, id), warn)
  const begin = (
    isMovedBySwitch: (id: string, cut: HostUsageLimitCut) => boolean,
    attributionCurrent: (id: string) => boolean,
    scopedSessionIds?: ReadonlySet<string>,
    spentHost?: (id: string, cut: HostUsageLimitCut) => boolean
  ) => {
    const active = verdicts.active
    const fallback = () =>
      verdicts.hasPending()
        ? { collect: () => {}, apply: () => verdicts.releasePending(scopedSessionIds) }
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
    let acquireCommit:
      | { id: string; provider: AutomaticSwitchProvider; signal?: AbortSignal }
      | undefined
    const check = ({ id, record, cut }: AutomaticAccountSwitchCut) => {
      const live = record ? store.getRecord(id) : null
      const current =
        record !== undefined &&
        active() &&
        !modelFallbackBlocked(cut, auto, context.now) &&
        !verdicts.cancelling(id, cut) &&
        (acquireCommit?.provider !== record.provider || !acquireCommit.signal?.aborted) &&
        live !== null &&
        live.provider === record.provider &&
        live.location.executionHostId === record.location.executionHostId &&
        live.location.workspaceId === record.location.workspaceId &&
        live.location.wslDistro === record.location.wslDistro &&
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
        live.options?.model === record.options?.model &&
        isUsageLimitChatOpen(store, id) &&
        !cancelsCut(live.usageLimitContinueCancel, cut) &&
        !auto?.isSupersededRun?.(
          id,
          cut.turnEndedAt,
          acquireCommit?.id === id ? 'refresh' : undefined
        ) &&
        !auto?.isWorkspaceAsleep(
          live.location.workspaceId,
          live.location.executionHostId,
          live.sleptAt === undefined
        ) &&
        switchRuntimeCurrent(record, live, () => attributionCurrent(id))
      return current === true &&
        record.provider === 'antigravity' &&
        context.deps.adapter?.usageLimitWork?.(id)?.schedule
        ? verdicts.deferSchedule(id, cut)
        : current
    }
    let deferred = false
    const isCurrent = (candidate: AutomaticAccountSwitchCut) => {
      const current = check(candidate)
      deferred ||= current === 'defer'
      return current === true
    }
    return {
      collect: (id: string, cut: HostUsageLimitCut) => {
        const entry = eligibleAccountSwitchCut(
          context.deps,
          id,
          cut,
          active(),
          verdicts.cancelling,
          after,
          (reason) => limits.attempt(id, cut, context.now(), reason)
        )
        if (entry?.record && check(entry) !== false) {
          const list = cuts.get(entry.record.provider) ?? []
          // The old agent may be gone by the time the continuation starts.
          if (entry.record.provider === 'antigravity') {
            entry.commandsRunning =
              context.deps.adapter?.usageLimitWork?.(id)?.command === true ||
              context.childWorkOpen(id, 'commands')
          }
          list.push(entry)
          cuts.set(entry.record.provider, list)
          return entry
        }
        return undefined
      },
      apply: async () => {
        await notes.flush(active)
        const released = new Set<string>()
        const deferredKeys = new Set<string>()
        const processedKeys = new Set<string>()
        let movedAny = false
        for (const { provider, adapter, cuts: batch } of switchBatches(adapters, cuts)) {
          const currentAfter = adapter.after()
          const candidates = batch.filter((candidate) => {
            const current = candidate.cut.turnEndedAt > currentAfter && check(candidate)
            if (current === 'defer') {
              deferredKeys.add(switchVerdictCutKey(candidate.id, candidate.cut))
            }
            if (
              current === true &&
              spentHost?.(candidate.id, candidate.cut) &&
              attributionCurrent(candidate.id)
            ) {
              const selected = adapter.terminal?.hostAccount()
              candidate.spentHost = () =>
                adapter.terminal?.hostAccount() === selected &&
                spentHost(candidate.id, candidate.cut)
            }
            return current === true
          })
          if (!candidates.length || !active()) {
            skipped.delete(provider)
            continue
          }
          const candidateKeys = candidates.map((c) => switchVerdictCutKey(c.id, c.cut))
          const now = context.now()
          const baseStamp = `${currentAfter}|${adapter.stateKey(now)}|${candidates
            .map((c, i) =>
              c.onward
                ? `${candidateKeys[i]}:onward:${c.onward.accountId}:${c.onward.cause ?? 'signed-out'}:${c.onward.signedOutAt}`
                : c.spentHost
                  ? `${candidateKeys[i]}:spent:${c.record?.lease.runtimeFence}:${(c.cut.resetsAt ?? Infinity) > now}`
                  : candidateKeys[i]
            )
            .join(',')}`
          const cdBefore = adapter.cooldownKeys?.(now) ?? []
          const stamp = `${baseStamp}|${cdBefore.join(',')}`
          const record = (
            batchCuts: readonly AutomaticAccountSwitchCut[],
            report: Report,
            moved?: Extract<typeof result, AutomaticAccountSwitchCut>
          ) => {
            const changed = verdicts.recordCandidates(
              batchCuts,
              moved,
              (c) => {
                const current = check(c)
                if (current !== true) {
                  return current
                }
                return attributionCurrent(c.id)
                  ? !c.spentHost && isMovedBySwitch(c.id, c.cut)
                  : 'defer'
              },
              deferredKeys,
              processedKeys,
              released,
              report
            )
            movedAny ||= changed
          }
          const prior = skipped.get(provider)
          if (prior && prior.stamp === stamp && now < prior.until) {
            record(candidates, prior.report)
            continue
          }
          const commitAtCut = <T>(trigger: AutomaticAccountSwitchCut, run: () => Promise<T>) =>
            context.serialize(trigger.id, async () => {
              const guard = adapter.holdsAcquire
                ? context.acquireAborts.begin(trigger.id)
                : undefined
              acquireCommit = { id: trigger.id, provider, signal: guard?.signal }
              try {
                const read = await (context.sessions.has(trigger.id)
                  ? readLoadedCut(trigger.id)
                  : readSavedUsageLimitSweepCut(journalDatabase, trigger.id))
                if (!read || read.fence !== trigger.cut.fence || !isCurrent(trigger)) {
                  return stop('person_or_newer_work')
                }
                const sameSignedOut = trigger.onward
                  ? read.signedOut?.at === trigger.onward.signedOutAt &&
                    read.signedOut.fence === trigger.cut.signedOut?.fence &&
                    (read.signedOut.cause ?? 'signed-out') ===
                      (trigger.onward.cause ?? 'signed-out') &&
                    read.signedOut.resetsAt === trigger.onward.resetsAt
                  : !read.signedOut
                const currentCut =
                  sameSignedOut &&
                  read.chain === trigger.cut.chain &&
                  read.switchOnly === trigger.cut.switchOnly &&
                  read.turnEndedAt === trigger.cut.turnEndedAt &&
                  usageLimitContinueIdentity(read) === usageLimitContinueIdentity(trigger.cut)
                return currentCut ? await run() : stop('person_or_newer_work')
              } finally {
                guard?.end()
                acquireCommit = undefined
              }
            })
          if (!adapter.idle()) {
            candidateKeys.forEach((key) => deferredKeys.add(key))
            continue
          }
          deferred = false
          let stopped: AutomaticSwitchStop | undefined
          const stop = (reason: AutomaticSwitchStop): undefined => {
            stopped ??= reason
          }
          let failed = false
          const result = await adapter
            .switch({
              provider,
              hostId: store.hostId,
              cuts: candidates,
              isCurrent,
              hasRoom: (c) => isMovedBySwitch(c.id, c.cut),
              commitAtCut,
              stop
            })
            .catch((error) => {
              failed = true
              warn(error)
              return undefined
            })
          const moved = result && !('reasons' in result) ? result : undefined
          const decided = takeDeferredSwitchCuts(result, candidates, candidateKeys, deferredKeys)
          const report = limits.batch(result, stopped, failed, context.now)
          const canNote = (cut: AutomaticAccountSwitchCut) =>
            cut.cut.turnEndedAt > adapter.after() &&
            isCurrent(cut) &&
            (!!moved || attributionCurrent(cut.id))
          const wroteReasons =
            result && 'reasons' in result && active()
              ? await notes.writeResult(result, adapter.label, canNote)
              : true
          if (moved) {
            skipped.delete(provider)
            record(candidates, report, moved)
            if (active()) {
              await notes.writeResult(moved, adapter.label, canNote)
            }
          } else {
            const failurePause =
              failed ||
              (stopped !== undefined &&
                (FAILURE_STOPS.has(stopped) || (!deferred && stopped === 'person_or_newer_work')))
            if (
              wroteReasons &&
              (failurePause ||
                (!deferred &&
                  stopped !== 'waiting' &&
                  adapter.idle() &&
                  adapter.after() === currentAfter))
            ) {
              const afterNow = context.now()
              const savedStamp = failurePause
                ? `${baseStamp}|${[...new Set([...cdBefore, ...(adapter.cooldownKeys?.(afterNow) ?? [])])].sort().join(',')}`
                : stamp
              skipped.set(provider, {
                report,
                stamp: savedStamp,
                until: Math.min(
                  afterNow + (failurePause ? FAILURE_SKIP_MS : UNCHANGED_SKIP_MS),
                  ...candidates.map(
                    ({ record }) =>
                      (record && auto?.earliestSwitchResetAt?.(record, now)) ?? Infinity
                  )
                )
              })
            }
            record(decided, report)
          }
        }
        await verdicts.reconcilePass(pendingAtStart, processedKeys, deferredKeys, released, {
          scopedSessionIds
        })
        return movedAny
      }
    }
  }
  return { ...verdicts, begin, limits }
}
