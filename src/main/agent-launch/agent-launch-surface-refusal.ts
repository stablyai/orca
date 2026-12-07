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
  agent: string | undefined
): AgentLaunchSurfaceUnavailableError {
  return new AgentLaunchSurfaceUnavailableError(
    `${formatAgentTypeLabel(agent)} only opens as a chat, and can't open as one here.`,
    'chat_only'
  )
}

/** A chat-only agent's program speaks a chat protocol: it never gets a terminal, nor is told to use one. */
export function refuseChatOnlyTerminal<R extends { mode: string }>(
  agent: string | undefined,
  decide: () => R
): R {
  if (!isChatOnlyTuiAgent(agent)) {
    return decide()
  }
  try {
    const receipt = decide()
    if (receipt.mode !== 'terminal') {
      return receipt
    }
  } catch (error) {
    if (!(error instanceof AgentLaunchSurfaceUnavailableError)) {
      throw error
    }
  }
  throw chatOnlyLaunchRefusal(agent)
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
