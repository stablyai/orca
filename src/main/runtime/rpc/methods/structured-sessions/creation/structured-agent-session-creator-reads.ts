import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { PreparedStructuredAgentSessionCreate } from './structured-agent-session-create'

/** A person's client subscribes only once its chat exists, maybe after the agent its create starts. */
export function expectCreatorToReadPromptSuggestions(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  create: { sessionId: string; agent: string }
): void {
  host.deps.agents
    .registration(create.agent)
    ?.adapter.promptSuggestionReaderExpected?.(create.sessionId)
}

/** Expects the creator once the create is admitted and about to start its agent, never on a replay. */
export function expectingCreatorToReadPromptSuggestions<
  Prepared extends Pick<PreparedStructuredAgentSessionCreate, 'host' | 'attachParams' | 'atRest'>
>(prepared: Prepared): Prepared {
  const { host, attachParams, atRest } = prepared
  const expect = (): void =>
    expectCreatorToReadPromptSuggestions(host, {
      sessionId: attachParams.envelope.sessionId,
      agent: attachParams.agent
    })
  if (!atRest) {
    // An older client's create starts the agent itself, with no step between admission and launch.
    expect()
    return prepared
  }
  if (!atRest.firstMessage) {
    return prepared
  }
  const beforeFirstMessage = async (): Promise<void> => {
    await atRest.beforeFirstMessage?.()
    expect()
  }
  return { ...prepared, atRest: { ...atRest, beforeFirstMessage } }
}
