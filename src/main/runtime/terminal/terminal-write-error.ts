import type { PermissionSource } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'

export class TerminalHandleStaleError extends Error {}
export class TerminalNotWritableError extends Error {}
export class AgentPromptBlockedError extends Error {
  constructor(readonly source?: PermissionSource) {
    super('agent_prompt_blocked')
  }
}
