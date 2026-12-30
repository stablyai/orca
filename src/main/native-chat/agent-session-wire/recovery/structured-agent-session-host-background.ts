import { wakeStructuredMailQueue } from '../../../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission'
import { groupWaitOver } from './structured-agent-session-usage-limit-published'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
export { startStructuredAgentSessionIdleCompaction as startIdleCompaction } from './structured-agent-session-idle-compaction'
import {
  attemptIdentity,
  readMigratedSavedUsageLimitCut,
  readSavedUsageLimitSweepCut,
  readUsageLimitCandidateSessions,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'
import { AUTO_CONTINUE_GRACE_MS } from '#shared/bots/core/bot-usage-limit-stop'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { eligibleAccountSwitchCut } from './structured-agent-session-switch-eligibility'
import { usageLimitAttributionBindingHolds } from './structured-agent-session-usage-limit-relaunch'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import {
  cutPredatesModelSwitch,
  usageLimitCutDisposition,
  type UsageLimitContinueAttempt,
  isUsageLimitChatOpen,
  usageLimitAsleep,
  waitingForManualContinue
} from './structured-agent-session-usage-limit-disposition'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionRunLaunchFence } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import { usageLimitContinueHostCalls } from './structured-agent-session-usage-limit-goal-resume'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { createAccountSwitchController } from './structured-agent-session-account-switch-controller'
import {
  createUnopenedRootRecovery,
  type UnopenedRootRecovery
} from './structured-agent-session-unopened-root-recovery'
export type { AccountSwitchVerdict } from './structured-agent-session-switch-verdicts'

export type UsageLimitMailHoldWake = {
  resetsAt: number
  /** Returns true when a chat's mail release actually activated and woke waiting mail. */
  wake: () => Promise<boolean>
}

export type UsageLimitSweepDeps = UsageLimitContinueDeps & {
  accountSwitch?: ReturnType<typeof createAccountSwitchController>
  updateMailHold?: (
    id: string,
    saved: HostUsageLimitCut,
    cut: HostUsageLimitCut & SwitchReset,
    holds: UsageLimitAccountHolds,
    attempts: ReadonlyMap<string, UsageLimitContinueAttempt>
  ) => UsageLimitMailHoldWake | undefined
  unopenedRoots?: UnopenedRootRecovery
  stopRootCommits?: () => void
}

export type UsageLimitDeliveryHooks = {
  read: (
    id: string,
    cut: HostUsageLimitCut | null
  ) => AgentSessionStatusSummary['usageLimitContinue']
  holdsEnd?: StructuredAgentSessionUsageLimitContinue['switchHoldsEnd']
}

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Parameters<typeof usageLimitContinueHostCalls>[0] &
    NonNullable<Parameters<typeof wakeStructuredMailQueue>[0]> & {
      reconcileRestartLeases?: () => Promise<void>
    },
  {
    conversationDelivery,
    clientDelivery: delivery,
    runtimeState
  }: {
    clientDelivery: Pick<
      StructuredAgentSessionClientDelivery,
      'publishStatus' | 'readUsageLimitCut' | 'reobserveTurnEnd'
    >
    conversationDelivery: {
      hasPendingWake(id: string): boolean
      pendingGoneRunRepairs?: {
        bindRecovered(listener: (id: string) => void): void
        promoteOnReaderSuccess(): void
      }
    }
    runtimeState: {
      hasDeliveryWork(id: string, scope?: 'execution'): boolean
      hasDirectActivity(id: string): boolean
    }
  }
): StructuredAgentSessionUsageLimitContinue {
  const { journalDatabase: db } = context.deps
  const readLoaded = (id: string) => delivery.readUsageLimitCut(id, true)
  let limit: StructuredAgentSessionUsageLimitContinue | undefined
  const hasUnreconciled = () => context.deps.store.hasUnreconciledLease()
  const unopenedRoots = createUnopenedRootRecovery({
    openDeps: context.deps,
    store: context.deps.store,
    sessions: context.sessions,
    serialize: context.serialize,
    reconcileLeases: async () => {
      await host.reconcileRestartLeases?.()
      return !hasUnreconciled()
    },
    now: context.now,
    hasUnreconciled,
    onRecordsChanged: context.deps.store.onRecordsChanged,
    onExternalCommit: (id) => limit?.invalidateSavedCut(id),
    onRecovered: (id) => limit?.recovered(id),
    logger: context.deps.logger
  })
  const emptyCuts = new WeakSet<HostUsageLimitCut>()
  limit = new StructuredAgentSessionUsageLimitContinue({
    host: context.deps,
    sessions: context.sessions,
    readLoadedCut: readLoaded,
    readSavedCut: (id) => readSavedUsageLimitSweepCut(db, id),
    readUsageLimitCandidates: (ids) => readUsageLimitCandidateSessions(db, ids),
    readMigratedSavedCut: (id, options) => readMigratedSavedUsageLimitCut(db, id, options),
    onReadSuccess: () => conversationDelivery.pendingGoneRunRepairs?.promoteOnReaderSuccess(),
    serialize: context.serialize,
    agentHasOpenWork: async (id, fence, quota) => {
      const child = context.sessions.get(id)?.child
      if (
        !child ||
        fence > child.fence ||
        fence < agentSessionRunLaunchFence(context.deps.store.getRecord(id), child.fence)
      ) {
        return false
      }
      const work = retainedStructuredAgentSessionWork(context, id)
      const openNonAgent = () => (work.nonAgentChildWorkOpen ?? work.childWorkOpen)(quota)
      return structuredAgentSessionChildHasOpenWork(
        { ...work, childWorkOpen: openNonAgent },
        await work.currentWork()
      )
    },
    ...usageLimitContinueHostCalls(host, context.now, context.deps),
    publish: delivery.publishStatus,
    accountSwitch: createAccountSwitchController(
      context,
      host,
      readLoaded,
      delivery.reobserveTurnEnd
    ),
    agentBusy: (id, filter) => {
      const child = context.sessions.get(id)?.child
      return (
        conversationDelivery.hasPendingWake(id) ||
        runtimeState.hasDeliveryWork(id, filter && 'execution') ||
        (child != null &&
          (child.phase === 'starting' ||
            context.childWorkOpen(id, filter) ||
            // Journal activity includes the child work that a filter lets go.
            (filter ? runtimeState.hasDirectActivity(id) : db.isSessionActive(id))))
      )
    },
    hasLiveAgent: (id) => context.sessions.get(id)?.child != null,
    updateMailHold(id, saved, cut, holds, attempts) {
      const { store, usageLimitAutoContinue: auto } = context.deps
      // Settings and cancellation can change after a sweep, even before the next card is claimed.
      const binding = holds.attributionBinding(id)
      const key = attemptIdentity(cut)
      const manualDeps = { host: context.deps, now: context.now }
      const current = (sweep = false) => {
        const now = context.now()
        const record = store.getRecord(id)
        const live = attempts.get(id)
        const attempt = live?.identity === key ? live : undefined
        // An unconfirmed final send may already have started the continuation.
        if (attempt?.unconfirmed) {
          return false
        }
        const sessionClear = () =>
          record !== null &&
          record.location.executionHostId === store.hostId &&
          isUsageLimitChatOpen(store, id) &&
          !usageLimitAsleep(auto, record)
        const guardsClear = () =>
          sessionClear() && usageLimitAttributionBindingHolds(id, context.deps, binding)
        // A cut from a model the chat left holds nothing; its mail runs on the new model.
        if (cutPredatesModelSwitch(record, cut)) {
          return sessionClear()
        }
        const { turnEndedAt, resetsAt = 0 } = cut
        // No continue comes for a limit that names no reset or ended over a day ago: its mail gets one
        // try a while after the turn.
        if (
          now - resetsAt > NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS &&
          !holds.schedulable(id, cut, now)
        ) {
          return (
            record !== null &&
            turnEndedAt !== undefined &&
            now > Math.max(turnEndedAt, resetsAt) + AUTO_CONTINUE_GRACE_MS &&
            guardsClear() &&
            !holds.readsSpent(id, now) &&
            (!eligibleAccountSwitchCut(
              context.deps,
              id,
              cut,
              auto?.isAutomaticAccountSwitchingOn?.() === true,
              () => false
            ) ||
              (auto?.earliestSwitchResetAt?.(record, now, turnEndedAt) === undefined &&
                auto?.automaticSwitchAdapters?.get(record.provider)?.idle() !== false))
          )
        }
        if (cut.resetsAt === undefined) {
          return false
        }
        // Queued mail never spends the one early try: its turn would start a new chain.
        const wait = { ...cut, resetsAt: cut.resetsAt, chain: Math.max(cut.chain, 1) }
        if (groupWaitOver(id, wait, holds, now)) {
          return true
        }
        const eligible =
          (usageLimitCutDisposition({
            cut,
            turnItemId: cut.turnItemId,
            continuable: auto?.isEnabled() !== false,
            cancel: record?.usageLimitContinueCancel,
            attempt
          }) === 'ended' ||
            (auto?.isAutomaticAccountSwitchingOn?.() !== true &&
              waitingForManualContinue(manualDeps, holds, id, cut))) &&
          guardsClear()
        if (!eligible) {
          return false
        }
        if (sweep) {
          holds.askForRelaunchRoom(id, cut, now)
        }
        return holds.ready(id, wait, now)
      }
      const wake = async (): Promise<boolean> => {
        try {
          let liveSession = context.sessions.get(id)
          if (!liveSession) {
            if (emptyCuts.has(saved) || !current(true)) {
              return false
            }
            const head = await db.readers.point({
              sessionId: id,
              operation: { kind: 'metadata' }
            })
            if (head.kind !== 'metadata' || head.queueWaitingCount === 0) {
              emptyCuts.add(saved)
              return false
            }
            if (!current(true)) {
              return false
            }
            liveSession = await host.conversation(id)
          }
          const queue = liveSession.journal.queuedMessages
          const previous = queue.releasedMailTurn
          queue.mailRelease = current(true) ? { turnItemId: cut.turnItemId, current } : undefined
          if (previous !== queue.mailRelease?.turnItemId && queue.waitingCount() !== 0) {
            host.queued.refresh(id)
            // The limit's end is the only news that comes for mail a restart holds behind it.
            if (
              queue.mailRelease &&
              (await queue.pauses()).some(({ reason }) => reason === 'restarted')
            ) {
              void wakeStructuredMailQueue(host, id, `orca_session_id:${id}`)
            }
            return Boolean(queue.mailRelease)
          }
          return false
        } catch (error) {
          context.deps.logger.warn('updating usage-limit mail hold failed', {
            scope: 'usage-limit-continue',
            sessionId: id,
            error
          })
          return false
        }
      }
      try {
        const resetsAt = cut.resetsAt ?? cut.turnEndedAt ?? 0
        const session = context.sessions.get(id)
        if (!session) {
          if (emptyCuts.has(saved) || !current(true)) {
            return undefined
          }
          return { resetsAt, wake }
        }
        const queue = session.journal.queuedMessages
        const previous = queue.releasedMailTurn
        if (!current(true)) {
          queue.mailRelease = undefined
          if (previous !== undefined && queue.waitingCount() !== 0) {
            host.queued.refresh(id)
          }
          return undefined
        }
        if (previous === cut.turnItemId || queue.waitingCount() === 0) {
          queue.mailRelease = { turnItemId: cut.turnItemId, current }
          return undefined
        }
        return { resetsAt, wake }
      } catch (error) {
        context.deps.logger.warn('updating usage-limit mail hold failed', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
        return undefined
      }
    },
    unopenedRoots,
    stopRootCommits: db.onSessionCommit(unopenedRoots.committed),
    now: context.now
  })
  conversationDelivery.pendingGoneRunRepairs?.bindRecovered((id) => limit?.recovered(id))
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

export function closeStatus(
  limit: () => Pick<StructuredAgentSessionUsageLimitContinue, 'evicted'>,
  delivery: Pick<StructuredAgentSessionClientDelivery, 'closeSession'>
): StructuredAgentSessionClientDelivery['closeSession'] {
  return (id, options) => {
    limit().evicted(id)
    delivery.closeSession(id, options)
  }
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
