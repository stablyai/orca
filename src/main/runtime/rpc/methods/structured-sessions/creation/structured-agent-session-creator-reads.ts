import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

/** Before a commit that starts an agent: its creator may subscribe only after that launch. */
export function expectCreatorToReadPromptSuggestions(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  create: { sessionId: string; agent: string }
): void {
  host.deps.agents
    .registration(create.agent)
    ?.adapter.promptSuggestionReaderExpected?.(create.sessionId)
}
