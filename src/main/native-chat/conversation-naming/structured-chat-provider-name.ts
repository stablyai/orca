import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  clampConversationNameFirstPrompt,
  conversationNameSeed
} from '../../../shared/source-control/ai/generation/conversation-name-generation'
import { isOrcaContextTitle } from './orca-context-title'
import { keepsAutomaticGeneration, runsOnChatModel } from './structured-chat-automatic-generation'
import type { StructuredChatNamingDeps } from './structured-chat-naming-types'

const DEFERRED_PROVIDER_TITLE_ENTRIES = 64
const FALLBACK_CONTEXT_ENTRIES = 256
const FIRST_MESSAGE_NAME_ENTRIES = 256
const GENERATED_NAME_ENTRIES = 256

const contextId = (record: Pick<AgentSessionRecord, 'providerContextBoundary'>) =>
  record.providerContextBoundary?.operationId ?? null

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
  >,
  forget: (sessionId: string) => void,
  refresh: (workspaceId: string, sessionId: string) => void,
  hasExplicitRequest: (sessionId: string) => boolean = () => false,
  isNaming: (sessionId: string) => boolean = () => false
) {
  const fallbackContexts = new Map<string, string | null>()
  const deferredTitles = new Map<string, { context: string | null; name: string }>()

  // Spares a chat already named by its agent the reads on every later turn.
  const firstMessageNames = new Map<string, { context: string | null; name: string | null }>()

  // Names made on the chat's model. The text alone can't tell one from a stand-in, and it stays once the switch is off.
  const generatedNames = new Map<string, { context: string | null; name: string | undefined }>()

  const isGeneratedName = (record: AgentSessionRecord): boolean => {
    const generated = generatedNames.get(record.sessionId)
    return generated?.name === record.conversationName && generated?.context === contextId(record)
  }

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

  /** The chat's own model names it and no run is under way: one failed, or a restart cut it off. */
  const chatModelNamingIsOver = (
    settings: ReturnType<StructuredChatNamingDeps['getSettings']>,
    record: AgentSessionRecord
  ): boolean =>
    record.conversationName !== undefined &&
    !isNaming(record.sessionId) &&
    runsOnChatModel(settings, record)

  const isFirstMessageName = async (sessionId: string, name: string): Promise<boolean> =>
    conversationNameSeed(
      clampConversationNameFirstPrompt(await deps.readJournalFirstPrompt(sessionId))
    ) === name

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

  /** Whether `title` may still replace the name `record` had. Settings and names can change during a read. */
  const mayReplaceName = (record: AgentSessionRecord, title: string): boolean => {
    const settings = deps.getSettings()
    const current = deps.getStore()?.getRecord(record.sessionId)
    return (
      !!current &&
      current.conversationName === record.conversationName &&
      contextId(current) === contextId(record) &&
      !isDisallowed(settings, current, title) &&
      !isGeneratedName(current) &&
      (!keepsAutomaticGeneration(settings, current) || chatModelNamingIsOver(settings, current)) &&
      !hasExplicitRequest(record.sessionId)
    )
  }

  return {
    setProviderName: async (sessionId: string, name: string): Promise<boolean> => {
      const normalized = normalizeAgentSessionConversationName(name)
      const store = deps.getStore()
      const record = normalized === null ? null : store?.getRecord(sessionId)
      if (!store || !record || normalized === null) {
        return false
      }
      const settings = deps.getSettings()
      if (isDisallowed(settings, record, normalized) || isGeneratedName(record)) {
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
        const { conversationName } = record
        // A generated name stays; a stand-in for one gives way.
        if (
          conversationName !== undefined &&
          mayReplaceName(record, normalized) &&
          (conversationName === persistedProviderTitle(record) ||
            (await isFirstMessageName(sessionId, conversationName))) &&
          mayReplaceName(record, normalized)
        ) {
          return (await applyName(store, record, normalized, conversationName)) !== null
        }
        if (conversationName === undefined || runsOnChatModel(settings, record)) {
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
      const context = contextId(record)
      const known = firstMessageNames.get(sessionId)
      const cached = known?.context === context ? known : undefined
      if (
        conversationName === undefined ||
        (cached && cached.name !== conversationName) ||
        !mayReplaceName(record, conversationName)
      ) {
        return
      }
      // A title refused while naming ran is kept here, then on the record. A fork's may be its source's.
      const ownTitle = await deps.readOwnTitle?.(sessionId)
      const deferred = deferredTitles.get(sessionId)
      const title =
        normalizeAgentSessionConversationName(ownTitle) ??
        (deferred?.context === context ? deferred.name : null) ??
        (record.forkedFrom ? null : persistedProviderTitle(record))
      if (title === null || title === conversationName) {
        return
      }
      if (!cached) {
        const name = (await isFirstMessageName(sessionId, conversationName))
          ? conversationName
          : null
        rememberBounded(firstMessageNames, sessionId, { context, name }, FIRST_MESSAGE_NAME_ENTRIES)
        if (name === null) {
          return
        }
      }
      const store = deps.getStore()
      if (store && mayReplaceName(record, title)) {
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
        isDisallowed(deps.getSettings(), current, candidate)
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

    keepGeneratedName: (record: AgentSessionRecord): void =>
      rememberBounded(
        generatedNames,
        record.sessionId,
        { context: contextId(record), name: record.conversationName },
        GENERATED_NAME_ENTRIES
      ),

    clearAutomaticFallback: (sessionId: string): void => {
      fallbackContexts.delete(sessionId)
      deferredTitles.delete(sessionId)
    }
  }
}
