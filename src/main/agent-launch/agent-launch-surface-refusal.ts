import { AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE } from '../../shared/agent-launch/contracts/agent-launch-surface'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import type { AgentLaunchModeReceipt } from '../../shared/agent-launch/contracts/agent-launch-intent'
import { isChatOnlyTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'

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

/** A chat-only agent's program speaks a chat protocol, so it never opens as a terminal. */
export function refuseChatOnlyTerminal(
  agent: string,
  receipt: AgentLaunchModeReceipt
): AgentLaunchModeReceipt {
  if (receipt.mode === 'terminal' && isChatOnlyTuiAgent(agent)) {
    throw new AgentLaunchSurfaceUnavailableError(
      `${formatAgentTypeLabel(agent)} only opens as a chat, and can't open as one here.`,
      'chat_only'
    )
  }
  return receipt
}
