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
import type { AccountSwitchVerdict } from './structured-agent-session-switch-verdicts'
import { createAccountSwitchController } from './structured-agent-session-account-switch-controller'

export type { AccountSwitchVerdict }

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

export function start(
  context: StructuredAgentSessionMutationContext,
  host: Parameters<typeof usageLimitContinueHostCalls>[0],
  delivery: Pick<
    StructuredAgentSessionClientDelivery,
    'publishStatus' | 'readUsageLimitCut' | 'reobserveTurnEnd'
  >
): StructuredAgentSessionUsageLimitContinue {
  const readLoadedSweepCut = (id: string) => delivery.readUsageLimitCut(id, true)
  const limit = new StructuredAgentSessionUsageLimitContinue({
    host: context.deps,
    sessions: context.sessions,
    readLoadedCut: readLoadedSweepCut,
    readSavedCut: (id) => readSavedUsageLimitSweepCut(context.deps.journalDatabase, id),
    readUsageLimitCandidates: (sessionIds) =>
      readUsageLimitCandidateSessions(context.deps.journalDatabase, sessionIds),
    readMigratedSavedCut: (id, options) =>
      readMigratedSavedUsageLimitCut(context.deps.journalDatabase, id, options),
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
      readLoadedSweepCut,
      delivery.reobserveTurnEnd
    ),
    liveAgentCount: () => {
      let count = 0
      for (const session of context.sessions.values()) {
        if (session.child !== null) {
          count += 1
        }
      }
      return count
    },
    hasLiveAgent: (id) => context.sessions.get(id)?.child != null,
    now: context.now
  })
  limit.start()
  return limit
}

export function opened(
  limit: Pick<StructuredAgentSessionUsageLimitContinue, 'forget'> | undefined,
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
