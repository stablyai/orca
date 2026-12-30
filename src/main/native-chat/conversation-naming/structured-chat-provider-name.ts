import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  clampConversationNameFirstPrompt,
  conversationNameSeed
} from '../../../shared/source-control/ai/generation/conversation-name-generation'
import { isOrcaContextTitle } from './orca-context-title'
import { keepsAutomaticGeneration } from './structured-chat-automatic-generation'
import type { StructuredChatNamingDeps } from './structured-chat-naming-types'

const DEFERRED_PROVIDER_TITLE_ENTRIES = 64
const FALLBACK_CONTEXT_ENTRIES = 256
const FIRST_MESSAGE_NAME_ENTRIES = 256
// Past this age a chat is known by its name, so its agent's title comes too late.
const OWN_TITLE_MAX_CHAT_AGE_MS = 24 * 60 * 60 * 1000

const contextId = (record: Pick<AgentSessionRecord, 'providerContextBoundary'>) =>
  record.providerContextBoundary?.operationId ?? null

const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/** A provider title may refine a first-message name, but must not turn a CJK prompt into an English-only title. */
export function providerTitleKeepsScript(
  firstMessageName: string | undefined,
  providerTitle: string
): boolean {
  return (
    firstMessageName === undefined ||
    !CJK_SCRIPT.test(firstMessageName) ||
    CJK_SCRIPT.test(providerTitle)
  )
}

/** A /clear starts a new conversation; a provider switch keeps the old one and its name. */
function conversationStartedAt(record: AgentSessionRecord): number {
  const boundary = record.providerContextBoundary
  return boundary && boundary.afterFence !== record.providerSwitchedAtFence
    ? boundary.clearedAt
    : record.createdAt
}

function persistedProviderTitle(record: AgentSessionRecord): string | null {
  const stored = record.providerConversationTitle
  if (!stored) {
    return null
  }
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  if (!head || head.nativeId !== stored.providerSessionId) {
    return null
  }
  return normalizeAgentSessionConversationName(stored.title)
}

function rememberBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key)
  map.set(key, value)
  for (const oldest of map.keys()) {
    if (map.size <= limit) {
      break
    }
    map.delete(oldest)
  }
}

export function createStructuredChatProviderNamer(
  deps: Pick<
    StructuredChatNamingDeps,
    | 'getStore'
    | 'getSettings'
    | 'workerTaskTitle'
    | 'isWorkerChat'
    | 'isBotHomeChat'
    | 'isBotHomeName'
    | 'readOwnTitle'
    | 'readJournalFirstPrompt'
    | 'now'
  >,
  forget: (sessionId: string) => void,
  refresh: (workspaceId: string, sessionId: string) => void,
  hasExplicitRequest: (sessionId: string) => boolean = () => false
) {
  const fallbackContexts = new Map<string, string | null>()
  const deferredTitles = new Map<string, { context: string | null; name: string }>()

  // Spares a chat already named by its agent the reads on every later turn.
  const firstMessageNames = new Map<string, { context: string | null; name: string | null }>()

  const isDisallowed = (
    settings: ReturnType<StructuredChatNamingDeps['getSettings']>,
    record: AgentSessionRecord,
    name: string
  ): boolean =>
    settings.nativeChatAutoName === false ||
    isOrcaContextTitle(name) ||
    record.conversationNameSource === 'user' ||
    deps.isBotHomeChat?.(record) === true ||
    deps.isBotHomeName?.(record, name) === true ||
    deps.isWorkerChat?.(record) === true ||
    Boolean(!record.providerContextBoundary && deps.workerTaskTitle(record))

  const applyName = async (
    store: NonNullable<ReturnType<StructuredChatNamingDeps['getStore']>>,
    record: AgentSessionRecord,
    normalized: string,
    expected: string | null | undefined
  ): Promise<AgentSessionRecord | null> => {
    const named = await store.compareAndSetConversationName(
      record.sessionId,
      normalized,
      expected,
      contextId(record)
    )
    if (named) {
      forget(record.sessionId)
      refresh(named.location.workspaceId, named.sessionId)
    }
    return named
  }

  return {
    setProviderName: async (
      sessionId: string,
      name: string,
      options?: { explicitRename?: boolean }
    ): Promise<boolean> => {
      const normalized = normalizeAgentSessionConversationName(name)
      const store = deps.getStore()
      const record = normalized === null ? null : store?.getRecord(sessionId)
      if (!store || !record || normalized === null) {
        return false
      }
      const settings = deps.getSettings()
      if (isDisallowed(settings, record, normalized)) {
        return false
      }
      if (
        options?.explicitRename !== true &&
        !providerTitleKeepsScript(record.conversationName, normalized)
      ) {
        return false
      }
      const context = contextId(record)
      const allowsFallback =
        fallbackContexts.has(sessionId) && fallbackContexts.get(sessionId) === context
      // Wait for eligible custom naming, but remember early titles in case prompt naming skips.
      if (
        keepsAutomaticGeneration(settings, record) &&
        (hasExplicitRequest(sessionId) || !allowsFallback)
      ) {
        if (record.conversationName === undefined) {
          rememberBounded(
            deferredTitles,
            sessionId,
            { context, name: normalized },
            DEFERRED_PROVIDER_TITLE_ENTRIES
          )
        }
        return false
      }
      deferredTitles.delete(sessionId)
      return (await applyName(store, record, normalized, undefined)) !== null
    },

    /** Replaces a name made of the first message with the title the chat's agent saved itself. */
    adoptOwnTitle: async (record: AgentSessionRecord): Promise<void> => {
      const { sessionId, conversationName } = record
      if ((deps.now ?? Date.now)() - conversationStartedAt(record) > OWN_TITLE_MAX_CHAT_AGE_MS) {
        return
      }
      const context = contextId(record)
      const replaceable = (title: string): boolean => {
        const settings = deps.getSettings()
        const current = deps.getStore()?.getRecord(sessionId)
        return (
          !!current &&
          current.conversationName === conversationName &&
          contextId(current) === context &&
          !isDisallowed(settings, current, title) &&
          !keepsAutomaticGeneration(settings, current) &&
          !hasExplicitRequest(sessionId)
        )
      }
      const known = firstMessageNames.get(sessionId)
      const cached = known?.context === context ? known : undefined
      if (
        conversationName === undefined ||
        (cached && cached.name !== conversationName) ||
        !replaceable(conversationName)
      ) {
        return
      }
      const title = normalizeAgentSessionConversationName(await deps.readOwnTitle?.(sessionId))
      if (title === null || title === conversationName) {
        return
      }
      if (!providerTitleKeepsScript(conversationName, title)) {
        return
      }
      if (!cached) {
        const prompt = clampConversationNameFirstPrompt(
          await deps.readJournalFirstPrompt(sessionId)
        )
        const name = conversationNameSeed(prompt) === conversationName ? conversationName : null
        rememberBounded(firstMessageNames, sessionId, { context, name }, FIRST_MESSAGE_NAME_ENTRIES)
        if (name === null) {
          return
        }
      }
      const store = deps.getStore()
      if (store && replaceable(title)) {
        await applyName(store, record, title, conversationName)
      }
    },

    allowAutomaticFallback: async (
      record: AgentSessionRecord
    ): Promise<AgentSessionRecord | null> => {
      const context = contextId(record)
      rememberBounded(fallbackContexts, record.sessionId, context, FALLBACK_CONTEXT_ENTRIES)
      const deferred = deferredTitles.get(record.sessionId)
      const store = deps.getStore()
      const current = store?.getRecord(record.sessionId)
      const candidate =
        deferred && deferred.context === context
          ? deferred.name
          : current
            ? persistedProviderTitle(current)
            : null
      if (
        !store ||
        !current ||
        candidate === null ||
        current.conversationName !== undefined ||
        contextId(current) !== context ||
        isDisallowed(deps.getSettings(), current, candidate) ||
        !providerTitleKeepsScript(current.conversationName, candidate)
      ) {
        if (deferred && deferredTitles.get(record.sessionId) === deferred) {
          deferredTitles.delete(record.sessionId)
        }
        return null
      }
      const named = await applyName(store, current, candidate, null)
      if (deferred && deferredTitles.get(record.sessionId) === deferred) {
        deferredTitles.delete(record.sessionId)
      }
      return named
    },

    clearAutomaticFallback: (sessionId: string): void => {
      fallbackContexts.delete(sessionId)
      deferredTitles.delete(sessionId)
    }
  }
}
