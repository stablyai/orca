/** The agent runs app tool calls without its own approval, so the person confirms this one first. */
export class McpAppConfirmationRequired extends Error {
  constructor(
    readonly tool: string,
    readonly confirmationId?: string
  ) {
    super(`Confirm ${tool} before the app runs it.`)
    this.name = 'McpAppConfirmationRequired'
  }
}
