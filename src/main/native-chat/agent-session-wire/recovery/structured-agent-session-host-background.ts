import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
export { startStructuredAgentSessionIdleCompaction as startIdleCompaction } from './structured-agent-session-idle-compaction'
import {
  readMigratedSavedUsageLimitCut,
  readSavedUsageLimitSweepCut,
  readUsageLimitCandidateSessions,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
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

export type UsageLimitSweepDeps = UsageLimitContinueDeps & {
  accountSwitch?: ReturnType<typeof createAccountSwitchController>
  unopenedRoots?: UnopenedRootRecovery
}

export type UsageLimitDeliveryHooks = {
  read: (
    id: string,
    cut: HostUsageLimitCut | null
  ) => AgentSessionStatusSummary['usageLimitContinue']
  exhaustionReason?: StructuredAgentSessionUsageLimitContinue['exhaustionReason']
  holdsEnd?: StructuredAgentSessionUsageLimitContinue['switchHoldsEnd']
}

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Parameters<typeof usageLimitContinueHostCalls>[0] & {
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
    conversationDelivery: { hasPendingWake(id: string): boolean }
    runtimeState: { hasDeliveryWork(id: string): boolean }
  }
): StructuredAgentSessionUsageLimitContinue {
  const { journalDatabase: db } = context.deps
  const readLoaded = (id: string) => delivery.readUsageLimitCut(id, true)
  const unopenedRoots = createUnopenedRootRecovery({
    openDeps: context.deps,
    store: context.deps.store,
    sessions: context.sessions,
    serialize: context.serialize,
    reconcileLeases: async () => {
      await host.reconcileRestartLeases?.()
      return !context.deps.store.listLeaseHolders().some((r) => r.lease.unreconciled)
    },
    logger: context.deps.logger
  })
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
      // Only non-agent background work holds auto-continue when moving away from a spent account.
      const openNonAgent = () => (work.nonAgentChildWorkOpen ?? work.childWorkOpen)()
      return structuredAgentSessionChildHasOpenWork(
        { ...work, childWorkOpen: openNonAgent },
        await work.currentWork()
      )
    },
    ...usageLimitContinueHostCalls(host, context.now),
    publish: delivery.publishStatus,
    accountSwitch: createAccountSwitchController(
      context,
      host,
      readLoaded,
      delivery.reobserveTurnEnd
    ),
    liveAgentCount: () => {
      let count = 0
      for (const [id, session] of context.sessions) {
        if (
          conversationDelivery.hasPendingWake(id) ||
          runtimeState.hasDeliveryWork(id) ||
          (session.child !== null &&
            (session.child.phase === 'starting' ||
              context.childWorkOpen(id) ||
              context.deps.journalDatabase.isSessionActive(id)))
        ) {
          count += 1
        }
      }
      return count
    },
    hasLiveAgent: (id) => context.sessions.get(id)?.child != null,
    unopenedRoots,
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
    'readState' | 'switchHoldsEnd' | 'exhaustionReason'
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
    exhaustionReason: (id, cut) => host.usageLimitContinue?.exhaustionReason(id, cut),
    holdsEnd: (id, cut) => host.usageLimitContinue?.switchHoldsEnd(id, cut) ?? false
  }
}
