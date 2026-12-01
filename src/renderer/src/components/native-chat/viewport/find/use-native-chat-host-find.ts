import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import {
  stepNativeChatFindLocally,
  type NativeChatFindInput,
  type NativeChatFindOutcome,
  type NativeChatFindPosition,
  type NativeChatFindResult
} from '../../../../../../shared/native-chat/find/native-chat-session-find'
import { useNativeChatViewRef } from '../../pane/ownership/native-chat-view-memory'
import { nativeChatFindStartOnScreen } from './native-chat-find-target'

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
      totalMatches: number
      activeIndex: number
      target: NativeChatFindTarget | null
      step: (delta: 1 | -1) => void
      selectIndex: (index: number) => void
    }

const QUERY_DEBOUNCE_MS = 100
const CONTENT_REFRESH_MS = 300

type Run = NativeChatFindSearch['run']
type Request = {
  run: Run
  query: string
  restoreOnly?: boolean
  start?: NativeChatFindPosition
  offset: number
  index?: number
  navigationId: number
}
type Shown = {
  run: Run
  query: string
  result: NativeChatFindResult
  activeIndex: number
  match: NativeChatFindPosition | null
  restoreOnly?: boolean
  navigationId: number
}

/** Runs only while the bar has a query; each newer request replaces the one before it. */
export function useNativeChatHostFind({
  search,
  query,
  isVisible,
  restoredQuery,
  rootRef
}: {
  search: NativeChatFindSearch | undefined
  query: string
  isVisible: boolean
  restoredQuery: string | null
  /** Transcript root used to read the message on screen where a new query starts. */
  rootRef: RefObject<HTMLDivElement | null>
}): NativeChatHostFind {
  const hasQuery = query.trim().length > 0
  const searchQuery = hasQuery ? query : ''
  const run = search?.run
  const [unsupportedRun, setUnsupportedRun] = useState<Run | null>(null)
  const [failed, setFailed] = useState<{ run: Run; query: string } | null>(null)
  const [request, setRequest] = useState<Request | null>(null)
  const [settled, setSettled] = useState<Request | null>(null)
  const [shown, setShown] = useState<Shown | null>(null)
  const keptMatchRef = useNativeChatViewRef<{
    query: string
    match: NativeChatFindPosition
  } | null>('find-host-active', null)
  const navigationRef = useRef(0)
  const localNavigationRef = useRef(0)
  const shownRef = useRef(shown)
  useLayoutEffect(() => {
    shownRef.current = shown
    if (shown && shown.run === run && shown.match) {
      keptMatchRef.current = { query: shown.query, match: shown.match }
    }
  }, [keptMatchRef, run, shown])
  const unsupported = run !== undefined && unsupportedRun === run
  const active = Boolean(run) && !unsupported && isVisible

  useEffect(() => {
    if (!active || !run || !searchQuery) {
      return
    }
    const timer = setTimeout(() => {
      const kept = keptMatchRef.current
      const restoreOnly = searchQuery === restoredQuery && kept?.query === searchQuery
      navigationRef.current += 1
      setRequest({
        run,
        query: searchQuery,
        start: restoreOnly ? kept.match : nativeChatFindStartOnScreen(rootRef.current),
        restoreOnly,
        offset: 0,
        navigationId: navigationRef.current
      })
    }, QUERY_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [active, keptMatchRef, restoredQuery, rootRef, run, searchQuery])

  useEffect(() => {
    if (!active || !run || !request || request.run !== run || request.query !== searchQuery) {
      return
    }
    const controller = new AbortController()
    const { query: submitted, start, offset, index } = request
    const localNavAtStart = localNavigationRef.current
    void run(
      {
        query: submitted,
        ...(index !== undefined ? { index } : { start, offset })
      },
      controller.signal
    ).then(
      (outcome) => {
        if (controller.signal.aborted) {
          return
        }
        setSettled(request)
        if ('unsupported' in outcome) {
          setUnsupportedRun(() => run)
          return
        }
        if ('error' in outcome) {
          // A superseded first search with no shown result falls back to DOM Find so pending never wedges.
          const currentShown = shownRef.current
          if (
            outcome.error !== 'superseded' ||
            currentShown?.run !== run ||
            currentShown.query !== submitted
          ) {
            setFailed({ run, query: submitted })
          }
          return
        }
        setFailed(null)
        // A local step superseded this background refresh; keep the newer selection and re-anchor on next refresh.
        if (request.restoreOnly && localNavigationRef.current !== localNavAtStart) {
          seenRevisionRef.current = null
          return
        }
        setShown({
          run,
          query: submitted,
          result: outcome,
          activeIndex: outcome.activeIndex,
          match: outcome.match,
          restoreOnly: request.restoreOnly,
          navigationId: request.navigationId
        })
      },
      () => {
        if (!controller.signal.aborted) {
          setSettled(request)
          setFailed({ run, query: submitted })
        }
      }
    )
    return () => controller.abort()
  }, [active, run, request, searchQuery])

  // Streamed rows change the counts: search again from the shown match, without moving to it.
  const revision = search?.revision
  const seenRevisionRef = useRef(revision)
  useEffect(() => {
    if (
      seenRevisionRef.current === revision ||
      !active ||
      !run ||
      request?.run !== run ||
      request.query !== searchQuery ||
      request !== settled
    ) {
      return
    }
    const timer = setTimeout(() => {
      seenRevisionRef.current = revision
      const currentShown = shownRef.current?.run === run ? shownRef.current : null
      const match = currentShown?.match
      setRequest((previous) =>
        previous?.run === run && previous.query === searchQuery
          ? {
              run,
              query: searchQuery,
              start: match ?? previous.start,
              offset: 0,
              navigationId: currentShown?.navigationId ?? previous.navigationId,
              restoreOnly: true
            }
          : previous
      )
    }, CONTENT_REFRESH_MS)
    return () => clearTimeout(timer)
  }, [active, searchQuery, revision, request, run, settled])

  const step = useCallback(
    (delta: 1 | -1) => {
      const current = shownRef.current
      if (!run || !current || current.run !== run || current.result.totalMatches === 0) {
        return
      }
      navigationRef.current += 1
      const navigationId = navigationRef.current
      const local = stepNativeChatFindLocally(current.result, current.activeIndex, delta)
      if (local) {
        localNavigationRef.current += 1
        setShown({ ...current, ...local, navigationId, restoreOnly: false })
        return
      }
      setRequest({
        run,
        query: current.query,
        start: current.match ?? undefined,
        offset: delta,
        navigationId
      })
    },
    [run]
  )

  const selectIndex = useCallback(
    (index: number) => {
      const current = shownRef.current
      if (!run || !current || current.run !== run || current.result.totalMatches === 0) {
        return
      }
      const total = current.result.totalMatches
      const normalized = ((index % total) + total) % total
      navigationRef.current += 1
      const navigationId = navigationRef.current
      const entry = current.result.navigation.find(
        (candidate) =>
          normalized >= candidate.startIndex && normalized < candidate.startIndex + candidate.count
      )
      if (entry) {
        localNavigationRef.current += 1
        setShown({
          ...current,
          activeIndex: normalized,
          match: {
            entryId: entry.entryId,
            occurrence: normalized - entry.startIndex,
            ...(entry.sequence !== undefined ? { sequence: entry.sequence } : {})
          },
          navigationId,
          restoreOnly: false
        })
        return
      }
      setRequest({
        run,
        query: current.query,
        offset: 0,
        index: normalized,
        navigationId
      })
    },
    [run]
  )

  const showing = shown && shown.run === run && shown.query === searchQuery ? shown : null
  const entryId = showing?.match?.entryId
  const occurrence = showing?.match?.occurrence
  const sequence = showing?.match?.sequence
  const navigationId = showing?.navigationId
  const restoreOnly = showing?.restoreOnly
  // Stable while the match is: the highlighter searches the page again when it changes.
  const target = useMemo(
    () =>
      entryId !== undefined && occurrence !== undefined && navigationId !== undefined
        ? {
            entryId,
            occurrence,
            ...(sequence !== undefined ? { sequence } : {}),
            navigationId,
            restoreOnly
          }
        : null,
    [entryId, occurrence, sequence, navigationId, restoreOnly]
  )
  const failedForQuery =
    Boolean(searchQuery) && failed?.run === run && failed?.query === searchQuery
  if (!active || failedForQuery) {
    return { mode: 'dom' }
  }
  return {
    mode: 'host',
    pending: searchQuery.length > 0 && !showing,
    totalMatches: showing?.result.totalMatches ?? 0,
    activeIndex: showing?.activeIndex ?? -1,
    target,
    step,
    selectIndex
  }
}
