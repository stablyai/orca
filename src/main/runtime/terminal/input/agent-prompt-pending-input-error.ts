/** The writer's pre-paste refusal when the composer holds other unsent text; no byte was written. */
export class AgentPromptPendingInputError extends Error {
  constructor(readonly pendingInput: string) {
    super('agent_prompt_pending_input')
    this.name = 'AgentPromptPendingInputError'
  }
}
