import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  stepNativeChatFindLocally,
  type NativeChatFindInput,
  type NativeChatFindOutcome,
  type NativeChatFindPosition,
  type NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import type { NativeChatOpenFind } from './native-chat-open-find'
import { useNativeChatViewRef } from '../../pane/ownership/native-chat-view-memory'

/** Searches the chat's whole history on the host that owns it. */
export type NativeChatFindSearch = {
  run: (input: NativeChatFindInput, signal?: AbortSignal) => Promise<NativeChatFindOutcome>
  /** Changes when the chat's content does, so open results refresh. */
  revision: unknown
}

/** A host match to show: `navigationId` changes on each search or step the reader makes. */
export type NativeChatFindTarget = NativeChatFindPosition & {
  navigationId: number
  restoreOnly?: boolean
}

export type NativeChatHostFind =
  | { mode: 'dom' }
  | {
      mode: 'host'
      /** No result for the typed query yet. */
      pending: boolean
      unavailable: boolean
      totalMatches: number
      activeIndex: number
      target: NativeChatFindTarget | null
      step: (delta: 1 | -1) => void
    }

const QUERY_DEBOUNCE_MS = 100
const CONTENT_REFRESH_MS = 300

type Request = {
  query: string
  openAt?: NativeChatOpenFind
  restoreOnly?: boolean
  start?: NativeChatFindPosition
  offset: number
  navigationId: number
}
type Shown = {
  query: string
  result: NativeChatFindResult
  activeIndex: number
  match: NativeChatFindPosition | null
  openAt?: NativeChatOpenFind
  restoreOnly?: boolean
  navigationId: number
}

/** Runs only while the bar has a query; each newer request replaces the one before it. */
export function useNativeChatHostFind({
  search,
  query,
  isVisible,
  openAt,
  restoredQuery,
  readStart
}: {
  search: NativeChatFindSearch | undefined
  query: string
  isVisible: boolean
  openAt: NativeChatOpenFind | null
  restoredQuery: string | null
  /** The message the reader is looking at, where a new query starts. */
  readStart: () => NativeChatFindPosition | undefined
}): NativeChatHostFind {
  const trimmed = query.trim()
  const [unsupported, setUnsupported] = useState(false)
  const [failedQuery, setFailedQuery] = useState<string | null>(null)
  const [request, setRequest] = useState<Request | null>(null)
  const [settled, setSettled] = useState<Request | null>(null)
  const [shown, setShown] = useState<Shown | null>(null)
  const keptMatch = useNativeChatViewRef<{
    query: string
    match: NativeChatFindPosition
    openAt?: NativeChatOpenFind
  } | null>('find-host-active', null)
  const navigationRef = useRef(0)
  const shownRef = useRef(shown)
  useLayoutEffect(() => {
    shownRef.current = shown
    if (shown?.match) {
      keptMatch.current = { query: shown.query, match: shown.match, openAt: shown.openAt }
    }
  }, [keptMatch, shown])
  const startHere = useEffectEvent(readStart)
  const run = search?.run
  const active = Boolean(run) && !unsupported && isVisible

  useEffect(() => {
    if (!active || !trimmed) {
      return
    }
    const timer = setTimeout(
      () => {
        const kept = keptMatch.current
        const restoreOnly =
          trimmed === restoredQuery &&
          kept?.query === trimmed &&
          (!openAt || openAt === kept.openAt)
        navigationRef.current += 1
        setRequest({
          query: trimmed,
          ...(restoreOnly
            ? { start: kept.match, restoreOnly: true }
            : openAt
              ? { openAt }
              : { start: startHere() }),
          offset: 0,
          navigationId: navigationRef.current
        })
      },
      openAt ? 0 : QUERY_DEBOUNCE_MS
    )
    return () => clearTimeout(timer)
  }, [active, keptMatch, openAt, restoredQuery, trimmed])

  useEffect(() => {
    if (!active || !run || !request || request.query !== trimmed) {
      return
    }
    const controller = new AbortController()
    const { query: submitted, start, offset, openAt: anchor } = request
    void run(
      {
        query: submitted,
        start,
        offset,
        ...(anchor
          ? { messageAnchor: anchor.messageAnchor, sourceSessionId: anchor.sourceSessionId }
          : {})
      },
      controller.signal
    ).then(
      (outcome) => {
        if (controller.signal.aborted) {
          return
        }
        setSettled(request)
        if ('unsupported' in outcome) {
          setUnsupported(true)
          return
        }
        if ('error' in outcome) {
          setFailedQuery(submitted)
          return
        }
        setFailedQuery(null)
        setShown({
          query: submitted,
          result: outcome,
          activeIndex: outcome.activeIndex,
          match:
            outcome.match ??
            (outcome.anchorEntryId ? { entryId: outcome.anchorEntryId, occurrence: 0 } : null),
          ...(anchor ? { openAt: anchor } : {}),
          restoreOnly: request.restoreOnly,
          navigationId: request.navigationId
        })
      },
      () => {
        if (!controller.signal.aborted) {
          setSettled(request)
          setFailedQuery(submitted)
        }
      }
    )
    return () => controller.abort()
  }, [active, run, request, trimmed])

  // Streamed rows change the counts: search again from the shown match, without moving to it.
  const revision = search?.revision
  const seenRevisionRef = useRef(revision)
  useEffect(() => {
    if (
      seenRevisionRef.current === revision ||
      !active ||
      request?.query !== trimmed ||
      request !== settled
    ) {
      return
    }
    const timer = setTimeout(() => {
      seenRevisionRef.current = revision
      const match = shownRef.current?.match
      if (request.openAt && !match) {
        return
      }
      setRequest((previous) =>
        previous?.query === trimmed
          ? {
              query: trimmed,
              start: match ?? previous.start,
              offset: 0,
              navigationId: shownRef.current?.navigationId ?? previous.navigationId,
              restoreOnly: true
            }
          : previous
      )
    }, CONTENT_REFRESH_MS)
    return () => clearTimeout(timer)
  }, [active, trimmed, revision, request, settled])

  const step = useCallback((delta: 1 | -1) => {
    const current = shownRef.current
    if (!current || current.result.totalMatches === 0 || (current.openAt && !current.match)) {
      return
    }
    navigationRef.current += 1
    const navigationId = navigationRef.current
    const local = stepNativeChatFindLocally(current.result, current.activeIndex, delta)
    if (local) {
      setShown({ ...current, ...local, navigationId, restoreOnly: false })
      return
    }
    setRequest({
      query: current.query,
      start: current.match ?? undefined,
      offset: delta,
      navigationId
    })
  }, [])

  const showing = shown && shown.query === trimmed ? shown : null
  const unavailable = Boolean(openAt && showing?.openAt === openAt && !showing.match)
  const entryId = showing?.match?.entryId
  const occurrence = showing?.match?.occurrence
  const navigationId = showing?.navigationId
  const restoreOnly = showing?.restoreOnly
  // Stable while the match is: the highlighter searches the page again when it changes.
  const target = useMemo(
    () =>
      entryId !== undefined && occurrence !== undefined && navigationId !== undefined
        ? { entryId, occurrence, navigationId, restoreOnly }
        : null,
    [entryId, occurrence, navigationId, restoreOnly]
  )
  if (!active || failedQuery === trimmed) {
    if (openAt && trimmed && isVisible) {
      return {
        mode: 'host',
        pending: false,
        unavailable: true,
        totalMatches: 0,
        activeIndex: -1,
        target: null,
        step
      }
    }
    return { mode: 'dom' }
  }
  return {
    mode: 'host',
    pending: trimmed.length > 0 && !showing,
    unavailable,
    totalMatches: unavailable ? 0 : (showing?.result.totalMatches ?? 0),
    activeIndex: showing?.activeIndex ?? -1,
    target,
    step
  }
}
