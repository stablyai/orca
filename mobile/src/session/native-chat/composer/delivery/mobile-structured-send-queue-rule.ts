import { selectAgentSessionCurrentRequests } from '../../../../../../src/shared/agent-session/requests/agent-session-current-requests'
import { isStructuredAgentId } from '../../../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  structuredAgentSessionSendSwitchesAgent,
  structuredAgentSessionSendWire
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-delivery'
import type {
  StructuredAgentSessionSendControl,
  StructuredAgentSessionTargetSelection
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionState } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  structuredAgentSessionFollowUpsQueue,
  structuredAgentSessionQueueEnabled
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'

/** The desktop's rule: the alternate flips the setting first, then the queue's own rules decide. */
export function mobileStructuredSendQueues(
  queueCapable: boolean,
  queueFollowUps: boolean,
  state: Pick<StructuredAgentSessionState, 'items' | 'currentRequests' | 'queuedMessages'>,
  send: { alternate?: boolean; isWorking: boolean; stopping: boolean } = {
    isWorking: false,
    stopping: false
  }
): boolean {
  return (
    queueCapable &&
    structuredAgentSessionQueueEnabled(
      structuredAgentSessionFollowUpsQueue(queueFollowUps, send),
      state,
      selectAgentSessionCurrentRequests(state)
    )
  )
}

export function resolveMobileStructuredSendControl(args: {
  agent: string | null
  switchCapable: boolean
  preserveHostStagedTarget?: boolean
  queueCapable: boolean
  queueFollowUps: boolean
  state: Pick<StructuredAgentSessionState, 'items' | 'currentRequests' | 'queuedMessages'>
  intent?: { alternate?: boolean; interrupt?: boolean }
  isWorking: boolean
  stopping: boolean
  isOrdinaryComposerSend: boolean
  pinActiveAgent?: boolean
  explicitTarget?: StructuredAgentSessionTargetSelection
  stagedTarget?: StructuredAgentSessionTargetSelection
  captureSelection: () => Pick<StructuredAgentSessionSendControl, 'options' | 'selection'>
}) {
  const { agent, queueCapable, queueFollowUps, state } = args
  const validAgent = agent && isStructuredAgentId(agent) ? agent : undefined
  const fallback = args.preserveHostStagedTarget || !validAgent ? undefined : { agent: validAgent }
  const targetSelection = args.switchCapable
    ? (args.explicitTarget ??
      (args.pinActiveAgent && validAgent
        ? { agent: validAgent }
        : args.isOrdinaryComposerSend
          ? (args.stagedTarget ?? fallback)
          : undefined))
    : undefined
  const switches = structuredAgentSessionSendSwitchesAgent(
    targetSelection?.agent,
    agent ?? undefined
  )
  const requested = args.intent?.interrupt
    ? ('interrupt' as const)
    : mobileStructuredSendQueues(queueCapable, queueFollowUps, state, {
          ...args,
          alternate: args.intent?.alternate
        })
      ? ('queue-if-active' as const)
      : undefined
  return {
    ...structuredAgentSessionSendWire({
      requested,
      queueSupported: queueCapable,
      targetSelection,
      currentAgent: agent ?? ''
    }),
    ...(switches ? {} : args.captureSelection()),
    ...(args.switchCapable && !switches && validAgent && { optionsAgent: validAgent })
  }
}
