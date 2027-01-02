import type { AcpAgentError } from '../transport/acp-errors'

/** What the agent's own model command reported: the model it now runs, or why it refused. */
export type AcpModelCommandReply =
  | { applied: string }
  | {
      refused: 'notSignedIn' | 'modelUnavailable'
      detail: string
      /** The process never listed the model, so a fresh one may know it. */
      unlisted?: true
    }

/** The agent's own model command, for selections its model option cannot name. */
export type AcpModelCommand = {
  /** Only the model option's own "unknown model" refusal sends the value to the command. */
  refusedByOption(error: AcpAgentError): boolean
  /** The prompt failed because no model resolved, not because the agent is signed out. */
  noModel(error: AcpAgentError): boolean
  /** The first release whose command resolves what its option refuses; older ones take ids only. */
  resolvesSelectorsFrom: string
  /** First release where session/new awaits provider discovery and this command distinguishes missing auth from unlisted models. */
  probesSavedModelFrom?: string
  text(value: string): string
  reply(text: string): AcpModelCommandReply
}
