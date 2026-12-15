import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
export { startStructuredAgentSessionIdleCompaction as startIdleCompaction } from './structured-agent-session-idle-compaction'
import {
  readMigratedSavedUsageLimitCut,
  readSavedUsageLimitSweepCut,
  readUsageLimitCandidateSessions,
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { trackChatAccountSwitchAttempt } from '../../../telemetry/automatic-account-switch-telemetry'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import { sameAccountHome } from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { usageLimitContinueHostCalls } from './structured-agent-session-usage-limit-goal-resume'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
<<<<<<< HEAD
import { createAutomaticSwitchNoteWriter } from '../structured-agent-session-topo-note'
=======
import { createAutomaticSwitchNoteWriter } from '../structured-agent-session-orca-note'
import { takeDeferredSwitchCuts } from './structured-agent-session-switch-eligibility'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import {
  createAccountSwitchVerdicts,
  eligibleAccountSwitchCut
} from './structured-agent-session-switch-verdicts'
export type { AccountSwitchVerdict } from './structured-agent-session-switch-verdicts'

export type UsageLimitSweepDeps = UsageLimitContinueDeps & {
  accountSwitch?: ReturnType<typeof createAccountSwitchController>
}

export type UsageLimitDeliveryHooks = {
  read: (
    id: string,
    cut: HostUsageLimitCut | null
  ) => AgentSessionStatusSummary['usageLimitContinue']
  holdsEnd?: StructuredAgentSessionUsageLimitContinue['switchHoldsEnd']
}

function createAccountSwitchController(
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
  const verdicts = createAccountSwitchVerdicts(context, reobserveTurnEnd, warn, readLoadedCut)
  const notes = createAutomaticSwitchNoteWriter(host, (id) => isUsageLimitChatOpen(store, id), warn)
  const begin = (
    isMovedBySwitch: (id: string, cut: HostUsageLimitCut) => boolean,
    scopedSessionIds?: ReadonlySet<string>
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
    let acquireCommit: { provider: AutomaticSwitchProvider; signal: AbortSignal } | undefined
    const isCurrent = ({ id, record, cut }: AutomaticAccountSwitchCut) => {
      const live = record ? store.getRecord(id) : null
      return (
        record !== undefined &&
        active() &&
        !verdicts.cancelling(id, cut) &&
        (acquireCommit?.provider !== record.provider || !acquireCommit.signal.aborted) &&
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
        if (entry?.record && isCurrent(entry)) {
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
        let movedAny = false
        for (const [provider, adapter] of adapters) {
          const currentAfter = adapter.after()
          const candidates = (cuts.get(provider) ?? []).filter(
            (candidate) => candidate.cut.turnEndedAt > currentAfter && isCurrent(candidate)
          )
          if (!candidates.length || !active()) {
            skipped.delete(provider)
            continue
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
            continue
          }
          const commitAtCut = <T>(trigger: AutomaticAccountSwitchCut, run: () => Promise<T>) =>
            context.serialize(trigger.id, async () => {
              const guard = adapter.holdsAcquire
                ? context.acquireAborts.begin(trigger.id)
                : undefined
              acquireCommit = guard ? { provider, signal: guard.signal } : undefined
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
          if (!adapter.idle()) {
            candidateKeys.forEach((key) => deferredKeys.add(key))
            continue
          }
          let failed = false
          const result = await adapter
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
            movedAny ||= movedList.some((c) => !verdicts.wasSwitched(c.id, c.cut))
            skipped.delete(provider)
            record(moved)
            if (active()) {
              await notes.writeResult(moved, adapter.label, canNote)
            }
          } else {
            if (wroteReasons && adapter.idle() && (failed || adapter.after() === currentAfter)) {
              skipped.set(provider, {
                stamp,
                until: now + (failed ? FAILURE_SKIP_MS : UNCHANGED_SKIP_MS)
              })
            }
            verdicts.recordCandidates(decided, undefined, isMovedBySwitch, processedKeys, released)
          }
        }
        await verdicts.reconcilePass(pendingAtStart, processedKeys, deferredKeys, released, {
          scopedSessionIds
        })
        return movedAny
      }
    }
  }
  return { ...verdicts, begin }
}

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Parameters<typeof usageLimitContinueHostCalls>[0],
  delivery: Pick<
    StructuredAgentSessionClientDelivery,
    'publishStatus' | 'readUsageLimitCut' | 'reobserveTurnEnd'
  >
): StructuredAgentSessionUsageLimitContinue {
  const { journalDatabase: db } = context.deps
  const readLoaded = (id: string) => delivery.readUsageLimitCut(id, true)
  const limit = new StructuredAgentSessionUsageLimitContinue({
    host: context.deps,
    sessions: context.sessions,
    readLoadedCut: readLoaded,
    readSavedCut: (id) => readSavedUsageLimitSweepCut(db, id),
    readUsageLimitCandidates: (ids) => readUsageLimitCandidateSessions(db, ids),
    readMigratedSavedCut: (id, options) => readMigratedSavedUsageLimitCut(db, id, options),
    serialize: context.serialize,
    agentHasOpenWork: async (id, fence) => {
      if (context.sessions.get(id)?.child?.fence !== fence) {
        return false
      }
      const work = retainedStructuredAgentSessionWork(context, id)
      return structuredAgentSessionChildHasOpenWork(work, await work.currentWork())
    },
    ...usageLimitContinueHostCalls(host, context.now),
    publish: delivery.publishStatus,
    accountSwitch: createAccountSwitchController(
      context,
      host,
      readLoaded,
      delivery.reobserveTurnEnd
    ),
    now: context.now
  })
  limit.start()
  return limit
}

export function opened(
  limit: { forget: (id: string) => void } | undefined,
  queued: { onOpened: (id: string) => void },
  id: string
): void {
  limit?.forget(id)
  queued.onOpened(id)
}

type PublishedHost = Pick<StructuredAgentSessionHost, 'deps'> & {
  usageLimitContinue?: Pick<
    StructuredAgentSessionUsageLimitContinue,
    'readState' | 'switchHoldsEnd'
  >
}

export function published(host: PublishedHost, id: string, cut: HostUsageLimitCut | null) {
  return cut && isUsageLimitChatOpen(host.deps.store, id)
    ? host.usageLimitContinue?.readState(id, cut)
    : undefined
}

export function deliveryHooks(host: PublishedHost): UsageLimitDeliveryHooks {
  return {
    read: (id, cut) => published(host, id, cut),
    holdsEnd: (id, cut) => host.usageLimitContinue?.switchHoldsEnd(id, cut) ?? false
  }
}
