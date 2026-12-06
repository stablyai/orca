import { readAgentSessionContinuationSourceTitle } from '../../../shared/agent-session/conversation-context/agent-session-continuation'
import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { hasStructuredChatPromptText } from '../../../shared/agent-session/requests/structured-agent-session-first-prompt'
import {
  clampConversationNameFirstPrompt,
  conversationNameSeed
} from '../../../shared/source-control/ai/generation/conversation-name-generation'
import type { StructuredAgentSessionStatusObserverOptions } from '../agent-session-wire/observations/structured-agent-session-status-observation'
import { keepsAutomaticGeneration } from './structured-chat-automatic-generation'
import type { StructuredChatNamingDeps } from './structured-chat-naming-types'

type NamingStore = NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>

export function createStructuredChatStatusObserver(input: {
  deps: Pick<
    StructuredChatNamingDeps,
    'getStore' | 'getSettings' | 'readJournalFirstPrompt' | 'ownTitle'
  >
  attempted: Map<string, string | null>
  contextId: (record: AgentSessionRecord) => string | null
  runAuto: (record: AgentSessionRecord) => void
  hasActiveJob: (sessionId: string) => boolean
  isStillCurrent: (store: NamingStore, record: AgentSessionRecord) => boolean
  setName: (store: NamingStore, record: AgentSessionRecord, name: string) => Promise<void>
  warn: (sessionId: string, error: unknown) => void
}) {
  const { deps, attempted, contextId, runAuto, hasActiveJob, isStillCurrent, setName, warn } = input

  const adoptOwnTitle = (record: AgentSessionRecord): void => {
    const canAdopt = () =>
      Boolean(
        deps.ownTitle &&
        record.provider === 'claude' &&
        record.conversationName !== undefined &&
        record.conversationNameSource !== 'user' &&
        deps.getSettings().nativeChatAutoName !== false &&
        !keepsAutomaticGeneration(deps.getSettings(), record) &&
        !hasActiveJob(record.sessionId)
      )
    const store = deps.getStore()
    if (!store || !canAdopt()) {
      return
    }
    void (async () => {
      const firstPrompt = clampConversationNameFirstPrompt(
        await deps.readJournalFirstPrompt(record.sessionId)
      )
      if (
        !hasStructuredChatPromptText(firstPrompt) ||
        readAgentSessionContinuationSourceTitle(firstPrompt) !== null ||
        record.conversationName !== conversationNameSeed(firstPrompt) ||
        !isStillCurrent(store, record) ||
        !canAdopt()
      ) {
        return
      }
      const title = normalizeAgentSessionConversationName(await deps.ownTitle?.(record))
      if (
        !title ||
        title === record.conversationName ||
        !isStillCurrent(store, record) ||
        !canAdopt()
      ) {
        return
      }
      await setName(store, record, title)
    })().catch((error: unknown) => warn(record.sessionId, error))
  }

  return (
    summary: AgentSessionStatusSummary,
    options: StructuredAgentSessionStatusObserverOptions
  ): void => {
    if (options.replay || options.firstInputSubmissionKey === null) {
      return
    }
    try {
      const record = deps.getStore()?.getRecord(summary.sessionId)
      if (!record) {
        return
      }
      if (summary.status === 'idle' && options.previousStatus !== 'idle') {
        adoptOwnTitle(record)
      } else if (
        summary.status === 'working' &&
        attempted.get(summary.sessionId) !== contextId(record)
      ) {
        attempted.set(summary.sessionId, contextId(record))
        runAuto(record)
      }
    } catch (error) {
      warn(summary.sessionId, error)
    }
  }
}
