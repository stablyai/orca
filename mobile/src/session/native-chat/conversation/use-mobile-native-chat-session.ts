import type { MobileSessionItemPresentation } from '../../mobile-session-item-target'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { EMPTY_NATIVE_CHAT_TRANSCRIPT } from '#shared/native-chat/transcript/messages/native-chat-transcript-retention'
import {
  boundNativeChatWindow,
  createNativeChatMerger,
  replaceList
} from '#shared/native-chat/transcript/streaming/native-chat-merge'
import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '#shared/native-chat/native-chat-types'
import type { NativeChatTranscriptPage } from '#shared/native-chat/transcript/streaming/native-chat-transcript-frames'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  nativeChatSessionPageRead,
  transcriptReadCapabilities
} from '../agent-session/mobile-native-chat-page-read-operations'
import {
  applyMobileNativeChatStreamFrame,
  type MobileNativeChatStreamFrame
} from '../transcript/ingestion/mobile-native-chat-stream-frame'
import { keepMobileNativeChatStreamOpen } from '../transcript/ingestion/mobile-native-chat-stream-keeper'
import { createOpenCodeHistoryRefresh } from '../transcript/ingestion/mobile-opencode-history-refresh'
import {
  useMobileOlderPageLoader,
  type OlderPagePhase
} from '../transcript/ingestion/use-mobile-older-page-loader'
import * as cache from '../transcript/persistence/mobile-native-chat-transcript-cache'
import { terminalChatTranscriptIdentity } from '../transcript/persistence/mobile-native-chat-transcript-store'
import { noteChatTranscript } from '../transcript/persistence/mobile-native-chat-transcript-writer'
import { useStoredChatTranscript } from '../transcript/persistence/use-stored-chat-transcript'

import type { MobileNativeChatStatus } from '../status/mobile-native-chat-session-status'

export type MobileNativeChatSession = MobileSessionItemPresentation & {
  messages: NativeChatMessage[]
  askers?: AgentSessionHistoryPage['askers']
  status: MobileNativeChatStatus
  // Unsettled reads or passive resets may still hold another tab’s history; wait before interpreting empty messages as a seed/retirement boundary.
  transcriptLoading: boolean
  error?: string
  /** The read failed for good (damage, or a newer Orca's chat): the error says why, once, and
   *  there is nothing to send into. */
  readFailedFinally?: boolean
  /** While a chat fails to load: reads it again now, ahead of its own next try. */
  retryRead?: () => void
  /** This phone's /clear is out and its divider has not landed: the old rows are hidden. */
  clearing?: boolean
  hasMore: boolean
  olderPages?: OlderPagePhase
  loadEarlier: (maxPages?: number) => void
  /** Latest provider turn boundary from the transcript feed; absent from older hosts. */
  transcriptLifecycle?: NativeChatTurnLifecycle
  /** When the rows on screen were saved, while they are an earlier launch's copy no read has confirmed. */
  savedAt?: number | null
}

const INITIAL_LIMIT = 40
const PAGE = 60
const MAX_MESSAGES = 2000

// OpenCode rows carry their own page cursor, even when trimming drops the snapshot cursor.
function openCodePageCursor(messages: readonly NativeChatMessage[]): number | null {
  const offset = messages[0]?.transcriptOffset
  return offset !== undefined && Number.isSafeInteger(offset) && offset >= 0 ? offset : null
}

type PageWindow = {
  firstId: string | undefined
  beforeSource: string | undefined
  beforeOffset: number | null
  nextLimit: number
  pageLimit: number
}

function nextPageWindow(
  limit: number,
  live: NativeChatMessage[],
  cursor: number | null,
  copy: cache.MobileNativeChatCachedTranscript | undefined
): PageWindow | 'failed' | null {
  const initial = copy?.messages ?? live
  const firstId = initial[0]?.id
  const beforeSource = initial[0]?.transcriptSource
  const beforeOffset = copy ? (copy.beforeOffset ?? null) : cursor
  // A replacement and stream end can land together before the cache publishes the new window.
  if (
    live.length &&
    (live[0]?.id !== firstId ||
      live[0]?.transcriptSource !== beforeSource ||
      cursor !== beforeOffset)
  ) {
    return 'failed'
  }
  // Only cursorless reads need to grow the previous request. Cursor pages fill the space left now.
  const held = beforeOffset === null ? Math.max(limit, initial.length) : initial.length
  const nextLimit = Math.min(held + PAGE, MAX_MESSAGES)
  return nextLimit > held
    ? { nextLimit, pageLimit: nextLimit - held, firstId, beforeSource, beforeOffset }
    : null
}

type ReadSessionPage = Pick<NativeChatTranscriptPage, 'messages'> &
  Partial<Pick<NativeChatTranscriptPage, 'hasMore' | 'beforeOffset'>>

function extendPage(
  current: NativeChatMessage[],
  payload: unknown,
  page: PageWindow,
  unconfirmed: boolean
): cache.MobileNativeChatCachedTranscript | null {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    'error' in payload ||
    !('messages' in payload) ||
    !Array.isArray(payload.messages)
  ) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the forwarded page has rows and the legacy error variant was excluded.
  const result = payload as ReadSessionPage
  const { nextLimit, pageLimit, beforeOffset } = page
  let messages: NativeChatMessage[]
  let cursor: number | null = null
  let hasMore = result.messages.length >= nextLimit
  if (beforeOffset !== null && result.beforeOffset != null) {
    if (result.beforeOffset === beforeOffset && (result.messages.length || result.hasMore)) {
      return null
    }
    if (unconfirmed) {
      // A saved byte offset can point inside a rewritten transcript.
      const incoming = new Set(result.messages.map((message) => message.id))
      if (current.some((message) => incoming.has(message.id))) {
        return null
      }
    }
    messages = [...result.messages, ...current]
    cursor = result.beforeOffset
    hasMore = result.hasMore ?? result.messages.length >= pageLimit
  } else if (unconfirmed) {
    // Keep the saved rows wherever a growing tail overlaps, even if newer output has arrived.
    const start = result.messages.findIndex((message) => message.id === current[0]?.id)
    if (
      start === -1 ||
      current.some(
        (message, i) =>
          i + start < result.messages.length && result.messages[i + start]?.id !== message.id
      )
    ) {
      return null
    }
    messages = [...result.messages.slice(0, start), ...current]
  } else {
    const after = current.findIndex((message) => message.id === result.messages.at(-1)?.id)
    messages = after === -1 ? result.messages : [...result.messages, ...current.slice(after + 1)]
  }
  // Appends during the read may have filled part of the requested window.
  const rows = boundNativeChatWindow(messages, MAX_MESSAGES)
  return {
    messages: rows,
    beforeOffset: rows === messages ? cursor : null,
    hasMore
  }
}

function useHeldTranscript(identity: string | null) {
  // Store completion and page settlement already render this hook. Read the latest snapshot on each.
  return useSyncExternalStore(subscribeToNothing, () =>
    identity === null ? undefined : cache.heldMobileNativeChatTranscript(identity)
  )
}

// Retain paged history across contiguous replay; ordered read windows replace while live appends merge by id.
export function useMobileNativeChatSession(args: {
  client: RpcClient | null
  // Resubscribe after transport loss while keeping cached rows visible through the outage.
  connected?: boolean
  /** Stable host/workspace source; unlike `client`, it survives manual reconnect. */
  sourceIdentity: string
  agent: string | null
  sessionId: string | null
  transcriptPath: string | null
}): MobileNativeChatSession {
  const { client, connected = true, sourceIdentity, agent, sessionId, transcriptPath } = args
  const [messages, setMessages] = useState<NativeChatMessage[]>([])
  const identity = terminalChatTranscriptIdentity(sourceIdentity, agent, sessionId, transcriptPath)
  const initialStatus: MobileNativeChatStatus =
    !client || !agent ? 'idle' : !sessionId ? 'waiting-session' : 'loading'
  // Tag settled outcomes by identity so a switched tab cannot inherit the previous transcript’s verdict.
  const [read, setRead] = useState<{
    client: RpcClient
    identity: string
    status: MobileNativeChatStatus
    // This read failed before it could confirm the cached rows on screen.
    rowsUnconfirmed?: boolean
  } | null>(null)
  // Discard settled state as soon as identity/client changes; view toggles must not revive ready over cleared rows.
  let current = read
  if (current !== null && (current.identity !== identity || current.client !== client)) {
    current = null
    setRead(null)
  }
  // Missing client/agent/session outranks previously settled outcomes.
  const settled = initialStatus === 'loading' ? current : null
  const status = settled ? settled.status : initialStatus
  const [error, setError] = useState<string | undefined>(undefined)
  const [lifecycle, setLifecycle] = useState<{
    identity: string
    lifecycle: NativeChatTurnLifecycle | undefined
  } | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const { phase: olderPages, load: loadOlderPages, supersede } = useMobileOlderPageLoader()
  const beforeOffsetRef = useRef<number | null>(null)
  const deletionVersionRef = useRef(0)
  // Cache the id index so live appends cost incoming rows rather than rescanning all history.
  const mergerRef = useRef(createNativeChatMerger())
  const limitRef = useRef(INITIAL_LIMIT)
  const identityRef = useRef(identity)
  const publishedRef = useRef<cache.MobileNativeChatCachedTranscript | undefined>(undefined)
  // Frames can settle or unsettle a page before React commits the new status.
  const readyRef = useRef(false)
  const settledReady = settled?.status === 'ready'
  useEffect(() => {
    if (settledReady) {
      const beforeOffset = beforeOffsetRef.current
      publishedRef.current = { messages, hasMore, beforeOffset }
      cache.cacheMobileNativeChatTranscript(identity, publishedRef.current)
      noteChatTranscript(
        identity,
        messages,
        () => client?.getState() === 'connected',
        (savedAt) => ({ kind: 'terminal', savedAt, messages, hasMore, beforeOffset })
      )
    }
  }, [client, identity, messages, hasMore, settledReady])
  const readingStore = useStoredChatTranscript({
    // A tab that names no session (or a structured one) has no copy of its own.
    identity: agent && sessionId ? identity : null,
    read: !cache.mobileNativeChatTranscriptCache.has(identity),
    turnSettled:
      settledReady && (lifecycle?.identity !== identity || lifecycle.lifecycle?.state !== 'working')
  })

  const setList = useCallback((next: readonly NativeChatMessage[]) => {
    replaceList(mergerRef.current, next)
    setMessages(mergerRef.current.list)
    return mergerRef.current.list
  }, [])

  // A page waiting for this client to reconnect still belongs to the same window.
  useLayoutEffect(() => {
    identityRef.current = identity
    publishedRef.current = undefined
    return supersede
  }, [client, identity, readingStore, supersede])

  useEffect(() => {
    let cancelled = false
    supersede({ keepLoading: connected })
    limitRef.current = INITIAL_LIMIT
    let snapshotSeen = false
    readyRef.current = false
    const cached = readingStore ? undefined : cache.heldMobileNativeChatTranscript(identity)
    if (cached && !cache.mobileNativeChatTranscriptCache.has(identity)) {
      cache.cacheMobileNativeChatTranscript(identity, cached)
    }
    const holdsCachedRows = Boolean(cached?.messages.length)
    setList(cached?.messages ?? EMPTY_NATIVE_CHAT_TRANSCRIPT)
    // A short list can request a page during layout. Arm it after this window's reset.
    setRead(
      client && agent && sessionId && !readingStore ? { client, identity, status: 'loading' } : null
    )
    setError(undefined)
    setHasMore(cached?.hasMore ?? false)
    beforeOffsetRef.current = cached?.beforeOffset ?? null
    if (!client || !connected || !agent || !sessionId || readingStore) {
      return
    }

    const history = createOpenCodeHistoryRefresh({
      client,
      agent,
      sessionId,
      transcriptPath,
      merger: mergerRef.current,
      retryPageSize: PAGE,
      publish: (page) => {
        if (beforeOffsetRef.current !== page.beforeOffset) {
          supersede()
        }
        const next = setList(boundNativeChatWindow(page.messages, MAX_MESSAGES))
        beforeOffsetRef.current = next.length === page.messages.length ? page.beforeOffset : null
        limitRef.current = Math.max(INITIAL_LIMIT, next.length)
        setHasMore(page.hasMore)
      }
    })
    const unsubscribe = keepMobileNativeChatStreamOpen({
      client,
      agent,
      sessionId,
      transcriptPath,
      limit: INITIAL_LIMIT,
      heldRows: () => mergerRef.current.list,
      onFrame: (raw, resuming) => {
        if (cancelled) {
          return
        }
        const frame = raw as MobileNativeChatStreamFrame
        // No file yet says nothing about rows this subscription already holds: unsettle the read, keep the rows.
        if (
          frame.type === 'snapshot' &&
          frame.pending &&
          (resuming || cache.heldMobileNativeChatTranscript(identity)?.messages.length)
        ) {
          history?.cancel()
          readyRef.current = false
          setRead({ client, identity, status: 'awaiting-transcript' })
          return
        }
        const applied = applyMobileNativeChatStreamFrame({
          merger: mergerRef.current,
          frame,
          // Bound by retained capacity, not the read page, so busy turns cannot drop rows under a scrolled-up reader.
          limit: MAX_MESSAGES,
          replaceSnapshot: !snapshotSeen,
          // A replacement can keep live pages only when older reads stop before the retained rows.
          retainOpenCodePages:
            !!history &&
            (snapshotSeen || cached?.savedAt === undefined) &&
            (frame.type !== 'replacement' || beforeOffsetRef.current !== null)
        })
        history?.observe(frame, applied)
        if (applied.kind === 'ignored') {
          return
        }
        if (applied.kind === 'error') {
          readyRef.current = false
          setRead({
            client,
            identity,
            status: 'error',
            rowsUnconfirmed: holdsCachedRows && !snapshotSeen
          })
          setError(applied.error)
          return
        }
        if (applied.rowsRemoved) {
          deletionVersionRef.current += 1
        }
        if (frame.type === 'snapshot' && !applied.pending) {
          // Pending windows establish no transcript base; the next real snapshot must still replace.
          snapshotSeen = true
        }
        if (
          applied.windowReplaced ||
          applied.hasMore === false ||
          (frame.type !== 'appended' && beforeOffsetRef.current === null)
        ) {
          // A growing-tail read can overwrite a newer replacement, even when its first row is unchanged.
          supersede()
        }
        if (applied.windowReplaced) {
          // Keep the grown paging limit for overlapping replays; reset only for fresh windows.
          limitRef.current = INITIAL_LIMIT
          beforeOffsetRef.current = applied.beforeOffset ?? null
          setHasMore(applied.hasMore ?? applied.messages.length >= INITIAL_LIMIT)
        }
        // Snapshots and replacements restate the boundary; appends only advance it.
        if (frame.type === 'appended' ? frame.lifecycle !== undefined : !applied.pending) {
          setLifecycle({ identity, lifecycle: frame.lifecycle })
        }
        setMessages(applied.messages)
        if (!applied.windowReplaced && applied.hasMore != null) {
          setHasMore(applied.hasMore)
        }
        if (!applied.windowReplaced && applied.beforeOffset != null) {
          beforeOffsetRef.current = applied.beforeOffset
        }
        if (applied.cursorInvalidated) {
          supersede()
          beforeOffsetRef.current = null
          setHasMore(true)
        }
        if (history && beforeOffsetRef.current === null && !applied.pending) {
          beforeOffsetRef.current = openCodePageCursor(applied.messages)
        }
        readyRef.current = !applied.pending
        setRead({ client, identity, status: applied.pending ? 'awaiting-transcript' : 'ready' })
      }
    })

    return () => {
      cancelled = true
      history?.cancel()
      unsubscribe()
    }
  }, [
    client,
    connected,
    agent,
    sessionId,
    transcriptPath,
    identity,
    readingStore,
    setList,
    supersede
  ])

  // Show the cached rows through any unsettled read: a reopen paints at once, and a disconnect or error can't blank the conversation.
  const held = useHeldTranscript(settledReady ? null : identity)
  const visibleMessages = settledReady ? messages : (held?.messages ?? EMPTY_NATIVE_CHAT_TRANSCRIPT)

  // Retain the host's hasMore at capacity. A live deletion can make room again.
  const canPage =
    visibleMessages.length < MAX_MESSAGES &&
    (settledReady ? hasMore : settled !== null && held?.hasMore === true)
  const loadEarlier = useCallback(
    (maxPages?: number) => {
      if (!client || !agent || !sessionId || !canPage || identityRef.current !== identity) {
        return
      }
      loadOlderPages(async ({ timeoutMs, isCurrent }) => {
        const source = cache.heldMobileNativeChatTranscript(identity)
        if (held && source !== held) {
          return 'end'
        }
        const rows = mergerRef.current.list
        const page = nextPageWindow(limitRef.current, rows, beforeOffsetRef.current, held)
        if (page === 'failed') {
          return page
        }
        if (!page) {
          if (held) {
            cache.cacheMobileNativeChatTranscript(identity, { ...held, hasMore: false })
          }
          setHasMore(false)
          return 'end'
        }
        const { nextLimit, pageLimit, firstId, beforeSource, beforeOffset } = page
        const deletionVersion = deletionVersionRef.current
        const response = await nativeChatSessionPageRead.request(
          client,
          {
            agent,
            sessionId,
            limit: beforeOffset === null ? nextLimit : pageLimit,
            capabilities: transcriptReadCapabilities(agent),
            ...(beforeOffset === null ? {} : { beforeOffset }),
            ...(beforeSource ? { beforeSource } : {}),
            ...(transcriptPath ? { transcriptPath } : {})
          },
          { timeoutMs, budgetSpansConnect: true }
        )
        const accepted = nativeChatSessionPageRead.interpret(response)
        // A contiguous replay can confirm the copy, or the stream can end while the page is in flight.
        const live = mergerRef.current.list
        const latest = cache.heldMobileNativeChatTranscript(identity)
        const copy = readyRef.current ? undefined : latest
        const current = live.length ? live : (copy?.messages ?? live)
        if (
          !isCurrent() ||
          (!readyRef.current && !copy) ||
          (latest !== source && latest !== publishedRef.current) ||
          current[0]?.id !== firstId ||
          current[0]?.transcriptSource !== beforeSource ||
          (current === live ? beforeOffsetRef.current : (copy?.beforeOffset ?? null)) !==
            beforeOffset
        ) {
          return 'end'
        }
        // A deletion can also affect rows beyond the verified window. Re-read within this gesture’s budget.
        if (deletionVersion !== deletionVersionRef.current) {
          return 'drew-nothing'
        }
        const next = extendPage(current, accepted.accepted ? accepted.value : null, page, !!copy)
        if (!next) {
          return 'failed'
        }
        limitRef.current = nextLimit
        beforeOffsetRef.current = next.beforeOffset
        const merged = setList(next.messages)
        if (copy) {
          cache.cacheMobileNativeChatTranscript(identity, { ...copy, ...next, messages: merged })
        }
        setHasMore(next.hasMore)
        return next.hasMore ? 'drew' : 'end'
      }, maxPages)
    },
    [client, agent, sessionId, transcriptPath, identity, held, canPage, setList, loadOlderPages]
  )

  return {
    // Withhold rows until they belong to this identity; passive reset otherwise exposes previous-tab history for one commit.
    messages: visibleMessages,
    status,
    // Rows left from an earlier visit or launch can't answer "is this ask still open?" until a read confirms them.
    transcriptLoading:
      status === 'loading' ||
      status === 'awaiting-transcript' ||
      settled?.rowsUnconfirmed === true ||
      held?.savedAt !== undefined,
    error,
    hasMore: canPage,
    olderPages,
    loadEarlier,
    transcriptLifecycle: lifecycle?.identity === identity ? lifecycle.lifecycle : undefined,
    savedAt: held?.savedAt ?? null
  }
}
