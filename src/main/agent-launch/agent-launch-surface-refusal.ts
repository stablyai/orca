import { AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE } from '../../shared/agent-launch/contracts/agent-launch-surface'
import type { AgentSessionRefusalReference } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

/** Proves no launch effects occurred, so replay may return the same definitive refusal. */
export class AgentLaunchSurfaceUnavailableError extends OrchestrationError {
  /** Private, so logs and JSON of this error stay as they were. */
  readonly #refusal?: AgentSessionRefusalReference

  /** `data` adds recovery (`nextSteps`) only; the code and message stay what older clients match. */
  constructor(
    message: string,
    /** Why the chat can't open, so a caller can add the recovery that fits it. */
    readonly reason?: string,
    data?: Record<string, unknown>,
    refusal?: AgentSessionRefusalReference
  ) {
    super(AGENT_LAUNCH_SURFACE_UNAVAILABLE_CODE, message, data)
    this.#refusal = refusal
  }

  get refusal(): AgentSessionRefusalReference | undefined {
    return this.#refusal
  }
}
