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
const SEED_CACHE_ENTRIES = 4096

function deriveAdoptableSeed(firstPrompt: string): string | null {
  return readAgentSessionContinuationSourceTitle(firstPrompt) !== null
    ? null
    : conversationNameSeed(firstPrompt)
}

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
  const inFlight = new Map<string, boolean>()
  const contextSeeds = new Map<string, { context: string | null; seed: string | null }>()

  const cacheSeed = (sessionId: string, context: string | null, seed: string | null) => {
    contextSeeds.delete(sessionId)
    contextSeeds.set(sessionId, { context, seed })
    if (contextSeeds.size > SEED_CACHE_ENTRIES) {
      const oldest = contextSeeds.keys().next().value
      if (oldest !== undefined) {
        contextSeeds.delete(oldest)
      }
    }
  }

  const noteSeed = (sessionId: string, context: string | null, firstPrompt: string | null) => {
    if (firstPrompt === null) {
      cacheSeed(sessionId, context, null)
      return
    }
    const prompt = clampConversationNameFirstPrompt(firstPrompt)
    if (hasStructuredChatPromptText(prompt)) {
      cacheSeed(sessionId, context, deriveAdoptableSeed(prompt))
    }
  }

  const forgetSeed = (sessionId: string) => {
    contextSeeds.delete(sessionId)
  }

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
    const recordContext = contextId(record)
    const cached = contextSeeds.get(record.sessionId)
    if (cached && cached.context === recordContext) {
      contextSeeds.delete(record.sessionId)
      contextSeeds.set(record.sessionId, cached)
      if (record.conversationName !== cached.seed) {
        return
      }
    }
    if (inFlight.has(record.sessionId)) {
      inFlight.set(record.sessionId, true)
      return
    }
    inFlight.set(record.sessionId, false)
    void (async () => {
      let seed: string | null
      if (cached && cached.context === recordContext) {
        seed = cached.seed
      } else {
        const firstPrompt = clampConversationNameFirstPrompt(
          await deps.readJournalFirstPrompt(record.sessionId)
        )
        if (!hasStructuredChatPromptText(firstPrompt)) {
          return
        }
        seed = deriveAdoptableSeed(firstPrompt)
        cacheSeed(record.sessionId, recordContext, seed)
      }
      if (
        !seed ||
        record.conversationName !== seed ||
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
    })()
      .catch((error: unknown) => warn(record.sessionId, error))
      .finally(() => {
        const retry = inFlight.get(record.sessionId) === true
        inFlight.delete(record.sessionId)
        if (retry) {
          const latest = deps.getStore()?.getRecord(record.sessionId)
          if (latest) {
            adoptOwnTitle(latest)
          }
        }
      })
  }

  const observe = (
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

  return Object.assign(observe, { noteSeed, forgetSeed })
}
