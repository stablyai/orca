import { AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE } from '../../shared/agent-launch/contracts/agent-launch-surface'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import { isChatOnlyTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-selection'

/** Proves no launch effects occurred, so replay may return the same definitive refusal. */
export class AgentLaunchSurfaceUnavailableError extends OrchestrationError {
  /** `data` adds recovery (`nextSteps`) only; the code and message stay what older clients match. */
  constructor(
    message: string,
    /** Why the chat can't open, so a caller can add the recovery that fits it. */
    readonly reason?: string,
    data?: Record<string, unknown>
  ) {
    super(AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE, message, data)
  }
}

export function chatOnlyLaunchRefusal(
  agent: string | undefined,
  reason = 'chat_only'
): AgentLaunchSurfaceUnavailableError {
  return new AgentLaunchSurfaceUnavailableError(
    `${formatAgentTypeLabel(agent)} only opens as a chat, and can't open as one here.`,
    reason,
    { chatOnly: true }
  )
}

/** The same refusal once a workspace exists for the launch, so it is never reported as effect-free. */
export class AgentLaunchSurfaceRefusedAfterEffectsError extends OrchestrationError {
  constructor(
    message: string,
    readonly reason?: string,
    data?: Record<string, unknown>
  ) {
    super(AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE, message, { chatOnly: true, ...data })
  }
}

/** A chat-only agent's program speaks a chat protocol: it never gets a terminal, nor is told to use one.
 *  The refusal keeps the downgrade's reason (a WSL project, say) so callers can add its recovery. */
export function refuseChatOnlyTerminal<R extends { mode: string; reason?: string }>(
  {
    agent,
    phase = 'before-effects'
  }: { agent?: string; phase?: 'before-effects' | 'created-workspace' },
  decide: () => R
): R {
  if (!isChatOnlyTuiAgent(agent)) {
    return decide()
  }
  // A refusal from `decide` already says why without suggesting a terminal (`chatSurfaceRefusal`).
  const receipt = decide()
  if (receipt.mode !== 'terminal') {
    return receipt
  }
  const refusal = chatOnlyLaunchRefusal(agent, receipt.reason ?? 'chat_only')
  if (phase === 'created-workspace') {
    throw new AgentLaunchSurfaceRefusedAfterEffectsError(refusal.message, refusal.reason)
  }
  throw refusal
}

/** Why a requested chat can't open; only an agent that also runs in a terminal is told to use one. */
export function chatSurfaceRefusal(
  agent: string | undefined,
  detail: string,
  reason: string
): AgentLaunchSurfaceUnavailableError {
  const label = formatAgentTypeLabel(agent)
  return isChatOnlyTuiAgent(agent)
    ? new AgentLaunchSurfaceUnavailableError(
        `${label} only opens as a chat, and can't open as one here because ${detail}.`,
        reason,
        { chatOnly: true }
      )
    : new AgentLaunchSurfaceUnavailableError(
        `${label} can't open as a chat here because ${detail}. Start it in a terminal instead.`,
        reason
      )
}
