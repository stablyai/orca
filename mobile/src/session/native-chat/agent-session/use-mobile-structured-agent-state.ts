import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isRootAgentJournalItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionHistoryResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import { structuredAgentSessionHolderId } from '../../../../../src/shared/agent-session/view/structured-agent-session-holder'
import { startStructuredAgentSessionLiveRead } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-live-read'
import { isFinalAgentSessionReadRefusal } from '../../../../../src/shared/agent-session/failures/structured-agent-session-read-refusal'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  oldestStructuredAgentSessionCursor,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { subscribeConnectionRevival } from '../../../diagnostics/connection/connection-revival-signal'
import type { AgentJournalCursor } from '../../../../../src/shared/agent-session/journal/agent-session-journal-identity'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  createPromptSuggestionGate,
  olderHistoryPage,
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
import { useMobileUsageLimitLookback } from '../transcript/ingestion/use-mobile-usage-limit-lookback'
import { mobileStructuredAgentSessionWorking } from './mobile-structured-agent-session-working'
import { mobileLiveTextViewer } from './mobile-live-text-viewer'
import { takeNamedChatPage } from './named-chat-read'
import { useStreamedTextPace } from './use-streamed-text-pace'
import {
  reduceStructuredChatState,
  resumableStructuredCursor,
  storedStructuredSessionState,
  unconfirmedStructuredStateSavedAt
} from '../transcript/persistence/mobile-native-chat-transcript-writer'
import { useStoredChatTranscript } from '../transcript/persistence/use-stored-chat-transcript'
import { useNoteStructuredChatTranscript } from './use-note-structured-chat-transcript'

const MAX_RETAINED_SESSION_STATES = 32
// One array, so a render never reads as a new queue.
const EMPTY_QUEUE: AgentSessionQueuedMessage[] = []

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
  // subagentRows: the reader draws subagents' own transcripts, so it asks for every agent's rows.
  reader: { showsPromptSuggestions?: boolean; subagentRows?: boolean } = {}
): {
  state: StructuredAgentSessionState
  stateRef: { readonly current: StructuredAgentSessionState }
  /** Null until the host publishes a queue (older hosts never do). */
  queuedMessages: AgentSessionQueuedMessage[] | null
  queuePause: AgentSessionQueuePause | null
  olderPages: OlderPagePhase
  loadEarlier: (maxPages?: number) => void
  retryRead: () => void
  /** When the transcript on screen was saved, while it is an earlier launch's copy no read has confirmed. */
  savedAt: number | null
  promptSuggestion: string | null
} {
  const { client, connected, enabled, sessionId, sessionKey } = args
  const showsPromptSuggestions = reader.showsPromptSuggestions === true
  const subagentRows = reader.subagentRows === true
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
  const liveRead = enabled && sessionKey !== null && state.status === 'ready'
  useNoteStructuredChatTranscript(client, liveRead ? sessionKey : null, state, subagentRows)
  const readingStore = useStoredChatTranscript({
    identity: enabled && sessionId ? sessionKey : null,
    read: !retained,
    turnSettled: liveRead && !mobileStructuredAgentSessionWorking(state)
  })
  const { phase: olderPages, load: loadOlderPages, supersede } = useMobileOlderPageLoader()
  const textPace = useStreamedTextPace(state)
  const stateRef = useRef(state)
  useLayoutEffect(() => {
    stateRef.current = state
  }, [state])

  const [retries, setRetries] = useState(0)
  const apply = useCallback(
    (action: StructuredAgentSessionAction) => {
      if (!sessionKey) {
        return
      }
      textPace.applied(action.type === 'event')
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
    [sessionKey, textPace]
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
    const readAhead = stateRef.current.epoch === null ? takeNamedChatPage(client, sessionId) : null
    // The ref follows a render later than the page it was read from.
    let readAheadCursor: AgentJournalCursor | null = null
    const read = startStructuredAgentSessionLiveRead({
      ...(readAhead
        ? {
            hydrate: async (shouldStop: () => boolean) => {
              const page = await readAhead
              if (page && !shouldStop()) {
                readAheadCursor = page.liveCursor ?? page.window.nextCursor
                apply({ type: 'history-page', page })
              }
            }
          }
        : {}),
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
      getCursor: () => resumableStructuredCursor(stateRef.current),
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
      subagentRows,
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
    retries,
    sessionId,
    sessionKey,
    showsPromptSuggestions,
    subagentRows,
    supersede
  ])

  const retryRead = useCallback(() => setRetries((count) => count + 1), [])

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
          result = await callAgentSession(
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
      let result: AgentSessionHistoryResult
      try {
        const page = await olderHistoryPage(client, sessionId, cursor, timeoutMs, subagentRows)
        if (!page) {
          return 'failed'
        }
        result = await callAgentSession<AgentSessionHistoryResult>(
          client,
          'agentSession.history',
          page.params,
          page.timeoutMs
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
    })
  }, [apply, client, loadOlderPages, sessionId, sessionKey, subagentRows])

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

  useMobileUsageLimitLookback({ state, sessionKey, loadingEarlier, loadEarlier })

  // A published null is an empty queue; only an absent list is no claim.
  const queuedMessages =
    state.queuedMessages === undefined ? null : (state.queuedMessages ?? EMPTY_QUEUE)
  const savedAt = unconfirmedStructuredStateSavedAt(state)
  return {
    state,
    stateRef,
    queuedMessages,
    queuePause: state.queuePause ?? null,
    olderPages,
    loadEarlier,
    retryRead,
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
