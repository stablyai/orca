import {
  clampConversationNameFirstPrompt,
  conversationNameSeed
} from '../../../shared/source-control/ai/generation/conversation-name-generation'
import { readAgentSessionContinuationSourceTitle } from '../../../shared/agent-session/conversation-context/agent-session-continuation'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { hasStructuredChatPromptText } from '../../../shared/agent-session/requests/structured-agent-session-first-prompt'

export async function seedStructuredChatName(
  store: {
    compareAndSetConversationName: (
      sessionId: string,
      name: string | null,
      expected: string | null,
      contextId?: string | null
    ) => Promise<AgentSessionRecord | null>
  },
  record: AgentSessionRecord,
  firstPrompt: string
) {
  const prompt = clampConversationNameFirstPrompt(firstPrompt)
  return store.compareAndSetConversationName(
    record.sessionId,
    readAgentSessionContinuationSourceTitle(prompt) ?? conversationNameSeed(prompt),
    null,
    record.providerContextBoundary?.operationId ?? null
  )
}

export async function seedReleasedStructuredChatName(
  store: Parameters<typeof seedStructuredChatName>[0],
  record: AgentSessionRecord,
  readJournalFirstPrompt: (sessionId: string) => Promise<string>,
  stillCurrent: () => boolean,
  onSeeded: (record: AgentSessionRecord) => void,
  onError: (error: unknown) => void
) {
  try {
    const firstPrompt = await readJournalFirstPrompt(record.sessionId)
    const seeded =
      hasStructuredChatPromptText(firstPrompt) && stillCurrent()
        ? seedStructuredChatName(store, record, firstPrompt)
        : null
    const named = await seeded
    if (named) {
      onSeeded(named)
    }
    return named
  } catch (error) {
    onError(error)
    return null
  }
}
