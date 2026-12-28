import { useNativeChatOlderHistory } from '../../../viewport/history/use-native-chat-older-history'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  NATIVE_CHAT_SOURCE_PRIORITY,
  type NativeChatMessage
} from '../../../../../../../shared/native-chat/native-chat-types'
import {
  boundNativeChatWindow,
  createNativeChatMerger,
  replaceList
} from '../../../../../../../shared/native-chat/transcript/streaming/native-chat-merge'
import { mergeNativeChatLiveSession } from '../../../../../../../shared/native-chat/transcript/streaming/native-chat-live-status'
import { errorMessage } from '../../../../../../../shared/errors/error-message'
import {
  hasMoreNativeChatHistory,
  NATIVE_CHAT_INITIAL_LIMIT
} from '@/runtime/native-chat/session-read/native-chat-pagination'
import type {
  NativeChatLiveSession,
  ReadState,
  UseNativeChatLiveSessionArgs
} from './native-chat-live-session-contract'
import { getNativeChatSessionTransport } from './native-chat-session-transport'
import { useNativeChatTranscriptLifecycle } from './use-native-chat-transcript-lifecycle'
import { useNativeChatHookStatus } from '../../status/use-native-chat-hook-status'
import { useNativeChatAssembledMessages } from '../assembly/use-native-chat-assembled-messages'
import { createNativeChatReadRetryTimer } from './native-chat-read-retry-timer'
import { openNativeChatTranscriptStream } from './native-chat-stream-teardown'
import { appendNativeChatLiveTail, NATIVE_CHAT_BROWSING_LIVE_ROWS } from './native-chat-live-tail'
import { useNativeChatHistoryTrim } from './use-native-chat-history-trim'
import { takeNativeChatOpenWake } from '../../../pane/routing/native-chat-open-wake'
import {
  EMPTY_NATIVE_CHAT_MESSAGES as EMPTY_MESSAGES,
  formatNativeChatSourceKey,
  mergeBoundedRowUpdates,
  nextNativeChatSubscriptionId as nextSubscriptionId,
  NO_NATIVE_CHAT_ROW_UPDATES as NO_UPDATES
} from './native-chat-row-updates'

// New transcripts may take minutes to flush (#8401); explicit host-pending frames override this guessed retry window.
export const NOTFOUND_RETRY_WINDOW_MS = 60_000

/** Read/tail the owning host’s transcript; pagination replaces the base while separate live appends survive rereads. */
export function useNativeChatLiveSession(
  args: UseNativeChatLiveSessionArgs
): NativeChatLiveSession {
  const { paneKey, agent, sessionId, transcriptPath, runtimeEnvironmentId, enabled = true } = args
  const transport = useMemo(
    () => getNativeChatSessionTransport(runtimeEnvironmentId ?? null),
    [runtimeEnvironmentId]
  )
  const [read, setRead] = useState<ReadState>({ phase: 'loading' })
  const [hasMore, setHasMore] = useState(false)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [olderHistoryGeneration, setOlderHistoryGeneration] = useState(0)
  const [transcriptSnapshot, setTranscriptSnapshot] = useState(0)
  const [transcriptLifecycle, transcriptLifecycleControl] = useNativeChatTranscriptLifecycle()
  const limitRef = useRef(NATIVE_CHAT_INITIAL_LIMIT)
  const historyHoldsRef = useRef(0)

  // Separate live appends from snapshots so pagination cannot lose in-flight content.
  const [appended, setAppended] = useState<NativeChatMessage[]>([])
  // In-place rewrites of rows this generation already holds; a new generation starts empty.
  const [updates, setUpdates] = useState(NO_UPDATES)
  // Cache the id index so each frame costs O(incoming), not O(existing).
  const appendMergerRef = useRef<ReturnType<typeof createNativeChatMerger>>(undefined!)
  if (appendMergerRef.current == null) {
    appendMergerRef.current = createNativeChatMerger(NATIVE_CHAT_SOURCE_PRIORITY)
  }

  const [hookState, hookStateStartedAt, hookHasWorkingSubagents] = useNativeChatHookStatus(paneKey)

  const latestEnabled = useRef(enabled)
  const latestPaneKey = useRef(paneKey)
  const latestBaseMessages = useRef(EMPTY_MESSAGES)
  useLayoutEffect(() => {
    latestEnabled.current = enabled
    latestPaneKey.current = paneKey
    latestBaseMessages.current = read.phase === 'ready' ? read.messages : EMPTY_MESSAGES
  }, [enabled, paneKey, read])
  const latestSessionId = useRef<string | null>(sessionId)
  latestSessionId.current = sessionId
  // Owner flips can retain sessionId; transport identity must also fence stale pagination.
  const latestTransport = useRef(transport)
  latestTransport.current = transport
  const transcriptEpochRef = useRef(0)
  const sourceKey = formatNativeChatSourceKey(args)
  const retainedSourceKeyRef = useRef(sourceKey)

  useEffect(() => {
    // Agent/path/owner rebinds may retain sessionId; invalidate every prior pagination generation.
    transcriptEpochRef.current += 1
    setOlderHistoryGeneration(transcriptEpochRef.current)
    setLoadingEarlier(false)
    const sourceChanged = retainedSourceKeyRef.current !== sourceKey
    retainedSourceKeyRef.current = sourceKey
    if (sourceChanged) {
      limitRef.current = NATIVE_CHAT_INITIAL_LIMIT
    }
    // A suspended pane keeps its committed transcript until its source changes.
    if (!enabled && !sourceChanged) {
      return () => undefined
    }
    transcriptLifecycleControl.reset()
    setRead(enabled && !sessionId ? { phase: 'ready', messages: [] } : { phase: 'loading' })
    replaceList(appendMergerRef.current, [])
    setAppended([])
    setUpdates(NO_UPDATES)
    setHasMore(false)
    if (!enabled || !sessionId) {
      return () => undefined
    }

    let cancelled = false
    // Authoritative frames outrank the independent read seed.
    let frameArrived = false
    // Host-confirmed missing transcripts are expected until flushed, not errors.
    let transcriptPending = false
    const retryTimer = createNativeChatReadRetryTimer()
    const retryStartedAt = Date.now()
    const activeSessionId = sessionId
    const wake = { wakeWslDistro: takeNativeChatOpenWake(latestPaneKey.current, sourceKey) }

    // Seed independently for silent streams, but never overwrite an authoritative frame.
    function loadSession(attempt: number): void {
      if (!latestEnabled.current || frameArrived || transcriptPending) {
        return
      }
      void transport
        .readSession(agent, activeSessionId, limitRef.current, transcriptPath ?? undefined, wake)
        .then((result) => {
          if (cancelled || !latestEnabled.current || frameArrived) {
            return
          }
          if (result && 'error' in result) {
            // The live stream owns confirmed missing-file recovery; older hosts need bounded seed retries.
            if (result.notFound && transcriptPending) {
              return
            }
            if (result.notFound && Date.now() - retryStartedAt < NOTFOUND_RETRY_WINDOW_MS) {
              retryTimer.schedule(attempt, () => loadSession(attempt + 1))
              return
            }
            setRead({ phase: 'error', error: result.error })
            return
          }
          const messages = boundNativeChatWindow(result?.messages ?? [], limitRef.current)
          transcriptLifecycleControl.replace(result?.lifecycle)
          setRead({ phase: 'ready', messages })
          setHasMore(hasMoreNativeChatHistory(messages.length, limitRef.current))
        })
        .catch((err: unknown) => {
          if (!cancelled && latestEnabled.current && !frameArrived) {
            setRead({ phase: 'error', error: errorMessage(err) })
          }
        })
    }

    loadSession(0)

    const subscriptionId = nextSubscriptionId()
    const closeStream = openNativeChatTranscriptStream(
      transport,
      {
        subscriptionId,
        agent,
        sessionId,
        transcriptPath: transcriptPath ?? undefined,
        limit: limitRef.current,
        wakeWslDistro: wake.wakeWslDistro
      },
      (frame) => {
        if (cancelled || !latestEnabled.current) {
          return
        }
        if (frame.type === 'snapshot' || frame.type === 'replacement') {
          // Snapshots/inode replacements start authoritative generations that stale pagination must not repaint.
          transcriptEpochRef.current += 1
          setOlderHistoryGeneration(transcriptEpochRef.current)
          setLoadingEarlier(false)
          if ('error' in frame && frame.error) {
            // Error frames carry no transcript; leave the independent seed eligible to repair the pane.
            setRead({ phase: 'error', error: frame.error })
            return
          }
          if (frame.type === 'snapshot' && frame.pending === true) {
            // Pending ends the spinner without consuming the in-flight seed or appended tail.
            transcriptPending = true
            // The host resolve poll owns recovery; stop duplicate renderer filesystem probes.
            retryTimer.cancel()
            setRead({ phase: 'awaiting' })
            return
          }
          frameArrived = true
          setTranscriptSnapshot(transcriptEpochRef.current)
          transcriptLifecycleControl.replace(frame.lifecycle)
          const messages = boundNativeChatWindow(frame.messages, limitRef.current)
          replaceList(appendMergerRef.current, messages)
          setAppended([])
          setUpdates(NO_UPDATES)
          setRead({ phase: 'ready', messages: appendMergerRef.current.list })
          setHasMore(frame.hasMore || messages !== frame.messages)
          return
        }
        if (frame.type === 'updated') {
          const base = latestBaseMessages.current
          const live = appendMergerRef.current.indexById
          setUpdates((current) => mergeBoundedRowUpdates(current, frame.messages, base, live))
          return
        }
        transcriptLifecycleControl.append(frame.lifecycle)
        const browsing = historyHoldsRef.current > 0
        const live = appendNativeChatLiveTail({
          merger: appendMergerRef.current,
          incoming: frame.messages,
          base: latestBaseMessages.current,
          limit: limitRef.current + (browsing ? NATIVE_CHAT_BROWSING_LIVE_ROWS : 0),
          detachedLimit: browsing ? undefined : NATIVE_CHAT_INITIAL_LIMIT
        })
        setAppended(live.list)
        if (live.detached) {
          limitRef.current = browsing ? limitRef.current : NATIVE_CHAT_INITIAL_LIMIT
          // The tail becomes the base, so paging resumes from its oldest row; pages for the old base are void.
          transcriptEpochRef.current += 1
          setOlderHistoryGeneration(transcriptEpochRef.current)
          setLoadingEarlier(false)
          latestBaseMessages.current = live.list
          setRead({ phase: 'ready', messages: live.list })
          setHasMore(true)
        }
      }
    )

    return () => {
      cancelled = true
      retryTimer.cancel()
      closeStream()
    }
  }, [agent, enabled, sessionId, sourceKey, transcriptPath, transport, transcriptLifecycleControl])

  const loadEarlier = useNativeChatOlderHistory({
    agent,
    sessionId,
    transcriptPath,
    transport,
    hasMore,
    read,
    liveTailRef: appendMergerRef,
    olderHistoryGeneration,
    transcriptLifecycleControl,
    limitRef,
    latestEnabled,
    latestSessionId,
    latestTransport,
    transcriptEpochRef,
    setLoadingEarlier,
    setRead,
    setHasMore
  })

  const { retainHistory, trimHistory } = useNativeChatHistoryTrim({
    sessionId,
    transport,
    read,
    historyHoldsRef,
    appendMergerRef,
    limitRef,
    latestEnabled,
    latestSessionId,
    latestTransport,
    transcriptEpochRef,
    setOlderHistoryGeneration,
    setLoadingEarlier,
    setRead,
    setHasMore,
    setAppended,
    setUpdates
  })

  // Keep status-only hook updates from rerunning the assembler.
  const { assembledMessages, normalizedMessages } = useNativeChatAssembledMessages({
    agent,
    sessionId,
    baseMessages: read.phase === 'ready' ? read.messages : EMPTY_MESSAGES,
    appended,
    updates
  })

  return useMemo<NativeChatLiveSession>(() => {
    const session = mergeNativeChatLiveSession({
      messages: normalizedMessages,
      sessionId,
      agent,
      hookState,
      stateStartedAt: hookStateStartedAt,
      transcriptLifecycle,
      statusTailMessage: assembledMessages.at(-1),
      hookHasWorkingSubagents,
      // Live content outranks stale errors/spinners; apply overrides only before any append (#8401).
      loading: read.phase === 'loading' && appended.length === 0,
      ...(read.phase === 'error' && appended.length === 0 ? { error: read.error } : {})
    })
    return {
      ...session,
      hasMore,
      loadingEarlier,
      olderHistoryGeneration,
      transcriptIdentity: `${sourceKey}:${transcriptSnapshot}`,
      loadEarlier,
      retainHistory,
      trimHistory,
      readPhase: read.phase
    }
  }, [
    normalizedMessages,
    assembledMessages,
    read,
    sessionId,
    agent,
    hookState,
    hookStateStartedAt,
    transcriptLifecycle,
    hookHasWorkingSubagents,
    hasMore,
    loadingEarlier,
    olderHistoryGeneration,
    sourceKey,
    transcriptSnapshot,
    loadEarlier,
    retainHistory,
    trimHistory,
    appended
  ])
}
