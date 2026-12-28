import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isRootAgentJournalItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import {
  type AgentSessionHistoryResult,
  AGENT_SESSION_HISTORY_MAX_LIMIT
} from '../../../../../src/shared/agent-session/agent-session-wire'
import { structuredAgentSessionHolderId } from '../../../../../src/shared/agent-session/view/structured-agent-session-holder'
import { startStructuredAgentSessionLiveRead } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-live-read'
import { isFinalAgentSessionReadRefusal } from '../../../../../src/shared/agent-session/failures/structured-agent-session-read-refusal'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_PAGES,
  nativeChatUsageLimitCutNeedsOlderRows
} from '../../../../../src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { subscribeConnectionRevival } from '../../../diagnostics/connection/connection-revival-signal'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  createPromptSuggestionGate,
  liveStructuredPromptSuggestion,
  type PromptSuggestionNegotiation
} from './mobile-structured-subscribe-capabilities'
import {
  agentSessionReadFailureRefusal,
  agentSessionReadRefusalText,
  callAgentSession
} from './mobile-structured-agent-session-rpc'
import {
  startMobileTranscriptHold,
  subscribeTranscriptAfterHold
} from './mobile-structured-transcript-subscription'
import {
  useMobileOlderPageLoader,
  type OlderPagePhase,
  type OlderPageReader
} from '../transcript/ingestion/use-mobile-older-page-loader'
import { mobileStructuredAgentSessionWorking } from './mobile-structured-agent-session-working'
import { mobileLiveTextViewer } from './mobile-live-text-viewer'
import {
  reduceStructuredChatState,
  noteChatTranscript,
  storedStructuredSessionState,
  storedStructuredCopy,
  unconfirmedStructuredStateSavedAt
} from '../transcript/persistence/mobile-native-chat-transcript-writer'
import { useStoredChatTranscript } from '../transcript/persistence/use-stored-chat-transcript'

const MAX_RETAINED_SESSION_STATES = 32

/** Match desktop's 48ms coalesce window; mobile text reveal already interpolates smoothly at 30fps over 180ms. */
const STREAMED_TEXT_COALESCE_MS = 48

export function useMobileStructuredAgentState(
  args: {
    onCommandsChanged?: () => void
    client: RpcClient | null
    sessionId: string | null
    sessionKey: string | null
    enabled: boolean
    // Reacquire holds after transport loss while keeping the transcript visible through the outage.
    connected: boolean
  },
  showsPromptSuggestions = false
): {
  state: StructuredAgentSessionState
  stateRef: { readonly current: StructuredAgentSessionState }
  /** Null until the host publishes a queue (older hosts never do). */
  queuedMessages: AgentSessionQueuedMessage[] | null
  queuePause: AgentSessionQueuePause | null
  olderPages: OlderPagePhase
  loadEarlier: (maxPages?: number) => void
  /** When the transcript on screen was saved, while it is an earlier launch's copy no read has confirmed. */
  savedAt: number | null
  promptSuggestion: string | null
} {
  const { client, connected, enabled, sessionId, sessionKey } = args
  const [promptSuggestionsFor, setPromptSuggestionsFor] =
    useState<PromptSuggestionNegotiation>(null)
  const commandsChanged = useRef(args.onCommandsChanged)
  useLayoutEffect(() => {
    commandsChanged.current = args.onCommandsChanged
  }, [args.onCommandsChanged])
  // Bound synchronous per-session retention so offline tab switches cannot grow memory indefinitely.
  const [sessionStates, setSessionStates] = useState<Map<string, StructuredAgentSessionState>>(
    () => new Map()
  )
  const retained = enabled && sessionKey ? sessionStates.get(sessionKey) : undefined
  const stored =
    enabled && sessionKey && !retained ? storedStructuredSessionState(sessionKey) : null
  const state = retained ?? stored ?? EMPTY_STRUCTURED_AGENT_SESSION
  // The phone's copy is written when a turn settles, on hidden and when the chat closes; never per frame.
  const liveRead = enabled && sessionKey !== null && state.status === 'ready'
  useEffect(() => {
    if (liveRead && sessionKey) {
      const isLive = () => client?.getState() === 'connected'
      noteChatTranscript(sessionKey, state, isLive, (at) => storedStructuredCopy(state, at))
    }
  }, [client, liveRead, sessionKey, state])
  const readingStore = useStoredChatTranscript({
    identity: enabled && sessionId ? sessionKey : null,
    read: !retained,
    turnSettled: liveRead && !mobileStructuredAgentSessionWorking(state)
  })
  const { phase: olderPages, load: loadOlderPages, supersede } = useMobileOlderPageLoader()
  const stateRef = useRef(state)
  useLayoutEffect(() => {
    stateRef.current = state
  }, [state])

  const apply = useCallback(
    (action: StructuredAgentSessionAction) => {
      if (!sessionKey) {
        return
      }
      setSessionStates((current) => {
        const previous =
          current.get(sessionKey) ??
          storedStructuredSessionState(sessionKey) ??
          EMPTY_STRUCTURED_AGENT_SESSION
        const next = reduceStructuredChatState(previous, action, Date.now())
        if (next === previous) {
          return current
        }
        const updated = new Map(current)
        updated.delete(sessionKey)
        updated.set(sessionKey, next)
        while (updated.size > MAX_RETAINED_SESSION_STATES) {
          const oldest = updated.keys().next().value
          if (oldest === undefined) {
            break
          }
          updated.delete(oldest)
        }
        return updated
      })
    },
    [sessionKey]
  )
  useEffect(() => {
    supersede()
    setPromptSuggestionsFor(null)
    if (!client || !sessionId || !enabled) {
      return
    }
    if (!connected || readingStore) {
      return
    }
    apply({ type: 'loading' })
    const holderId = structuredAgentSessionHolderId('mobile-chat')
    let ended = false
    const hold = startMobileTranscriptHold(client, sessionId, holderId, () => ended)
    const promptSuggestionGate = createPromptSuggestionGate(
      { sessionKey, client },
      () => ended,
      setPromptSuggestionsFor
    )
    const read = startStructuredAgentSessionLiveRead({
      applyRequests: apply,
      applyEvent: (event, options) => {
        apply({ type: 'event', event, ...options })
        promptSuggestionGate.onEvent(event)
        if (event.type !== 'end' && event.commandsChanged) {
          commandsChanged.current?.()
        }
      },
      applyError: (message, refusal) => {
        if (stateRef.current.epoch !== null && refusal === undefined) {
          return
        }
        apply(
          refusal
            ? { type: 'error', message: agentSessionReadRefusalText(refusal), refusal }
            : { type: 'error', message }
        )
      },
      getCursor: () => stateRef.current.cursor,
      onContactLost: promptSuggestionGate.onContactLost,
      onHistoryReadInvalidated: supersede,
      readCurrentRequests: (request) =>
        callAgentSession(client, 'agentSession.currentRequests', request),
      sessionId,
      subscribe: subscribeTranscriptAfterHold(
        client,
        hold.held,
        () => ended,
        promptSuggestionGate.onOpen
      ),
      coalesce: { ms: STREAMED_TEXT_COALESCE_MS },
      textAppend: hold.cached
        ? (hold.cached.textAppend ?? undefined)
        : hold.capabilities!.then((caps) => caps.textAppend),
      liveTextViewer: mobileLiveTextViewer(client, sessionId, hold),
      ...(showsPromptSuggestions
        ? {
            promptSuggestions: hold.cached
              ? hold.cached.promptSuggestions
              : hold.capabilities!.then((caps) => caps.promptSuggestions)
          }
        : {}),
      subscribeRetryNow: subscribeConnectionRevival
    })
    return () => {
      ended = true
      read.dispose()
      hold.release()
    }
  }, [
    apply,
    client,
    connected,
    enabled,
    readingStore,
    sessionId,
    sessionKey,
    showsPromptSuggestions,
    supersede
  ])

  const loadEarlier = useCallback(
    (maxPages?: number) => {
      const start = oldestStructuredAgentSessionCursor(stateRef.current)
      if (!client || !sessionId || !sessionKey || !stateRef.current.hasOlder || !start) {
        return
      }
      let cursor = start
      // Track all heads produced during this tap while refs lag commits; any other head proves live trimming and restarts paging from the new boundary.
      let heads = new Set([start.sequence])
      const intact = (): boolean => {
        const head = oldestStructuredAgentSessionCursor(stateRef.current)
        return head?.epoch === cursor.epoch && heads.has(head.sequence)
      }
      const readPage: OlderPageReader = async ({ timeoutMs, isCurrent }) => {
        if (!intact()) {
          const head = oldestStructuredAgentSessionCursor(stateRef.current)
          if (!head) {
            return 'end'
          }
          cursor = head
          heads = new Set([head.sequence])
        }
        let result: AgentSessionHistoryResult
        try {
          result = await callAgentSession<AgentSessionHistoryResult>(
            client,
            'agentSession.history',
            { sessionId, direction: 'before', cursor, limit: AGENT_SESSION_HISTORY_MAX_LIMIT },
            timeoutMs
          )
        } catch (error) {
          return isFinalAgentSessionReadRefusal(agentSessionReadFailureRefusal(error))
            ? 'unavailable'
            : 'failed'
        }
        if (!isCurrent()) {
          return 'end'
        }
        if (!result.ok) {
          return 'end'
        }
        if (!intact()) {
          return 'drew-nothing'
        }
        const { page } = result
        apply({ type: 'older-page', requestedCursor: cursor, page })
        const oldest = page.items[0]
        if (!page.hasOlder || !oldest) {
          return 'end'
        }
        heads.add(oldest.sequence)
        cursor = page.window.nextCursor
        // Subagent-only pages add no visible rows; keep paging until the reader has content or history ends.
        return page.items.some(isRootAgentJournalItem) ? 'drew' : 'drew-nothing'
      }
      loadOlderPages(readPage, maxPages)
    },
    [apply, client, loadOlderPages, sessionId, sessionKey]
  )

  // Auto-page once per invisible head: subagent-only windows cannot scroll to request earlier history, including byte-capped first pages.
  const drawsNothingFrom =
    state.status === 'ready' && state.hasOlder && !state.items.some(isRootAgentJournalItem)
      ? `${sessionKey}:${state.epoch}:${state.items[0]?.sequence}`
      : null
  const readBackFromRef = useRef<string | null>(null)
  const loadingEarlier = olderPages === 'loading'
  useEffect(() => {
    if (
      drawsNothingFrom === null ||
      loadingEarlier ||
      readBackFromRef.current === drawsNothingFrom
    ) {
      return
    }
    readBackFromRef.current = drawsNothingFrom
    loadEarlier()
  }, [drawsNothingFrom, loadEarlier, loadingEarlier])

  // Page back past a no-work wake turn to the turn its usage limit ended, one counted page per head.
  const usageLimitHiddenIn =
    state.status === 'ready' &&
    state.hasOlder &&
    drawsNothingFrom === null &&
    nativeChatUsageLimitCutNeedsOlderRows(state.items, state.submissions, state.latestTurn)
      ? `${sessionKey}:${state.epoch}`
      : null
  const headSequence = state.items[0]?.sequence
  const usageLimitLookbackRef = useRef<{ chat: string | null; heads: Set<number> }>({
    chat: null,
    heads: new Set()
  })
  useEffect(() => {
    if (usageLimitLookbackRef.current.chat !== usageLimitHiddenIn) {
      usageLimitLookbackRef.current = { chat: usageLimitHiddenIn, heads: new Set() }
    }
    const { heads } = usageLimitLookbackRef.current
    if (
      usageLimitHiddenIn === null ||
      headSequence === undefined ||
      loadingEarlier ||
      heads.has(headSequence) ||
      heads.size >= NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_PAGES
    ) {
      return
    }
    heads.add(headSequence)
    loadEarlier(1)
  }, [headSequence, loadEarlier, loadingEarlier, usageLimitHiddenIn])

  // A published null is an empty queue; only an absent list is no claim.
  const queuedMessages = state.queuedMessages === undefined ? null : (state.queuedMessages ?? [])
  const savedAt = unconfirmedStructuredStateSavedAt(state)
  return {
    state,
    stateRef,
    queuedMessages,
    queuePause: state.queuePause ?? null,
    olderPages,
    loadEarlier,
    savedAt,
    promptSuggestion: liveStructuredPromptSuggestion(
      state,
      savedAt,
      queuedMessages?.length ?? 0,
      promptSuggestionsFor,
      { enabled, connected, showsPromptSuggestions, sessionKey, client }
    )
  }
}
