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
import { isTextSearchQueryTooLarge } from '@/lib/text-search/text-match-ranges'

/** Searches the chat's whole history on the host that owns it. */
export type NativeChatFindSearch = {
  run: (input: NativeChatFindInput, signal?: AbortSignal) => Promise<NativeChatFindOutcome>
  revision: unknown
}

export type NativeChatFindTarget = NativeChatFindPosition & {
  navigationId: number
  restoreOnly?: boolean
}

export type NativeChatHostFind =
  | { mode: 'dom' }
  | {
      mode: 'host'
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
  start?: NativeChatFindPosition
  offset: number
  index?: number
  navigationId: number
  restoreOnly?: boolean
}
type Shown = {
  run: Run
  query: string
  result: NativeChatFindResult
  activeIndex: number
  match: NativeChatFindPosition | null
  navigationId: number
  restoreOnly?: boolean
}

/** Runs whole-chat host Find; falls back to DOM Find when unsupported or on error. */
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
  rootRef: RefObject<HTMLDivElement | null>
}): NativeChatHostFind {
  const searchQuery = query.trim().length > 0 && !isTextSearchQueryTooLarge(query) ? query : ''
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
  const active = Boolean(run) && run !== unsupportedRun && isVisible

  useEffect(() => {
    if (!active || !run || !searchQuery) {
      return
    }
    const timer = setTimeout(() => {
      const kept = keptMatchRef.current
      const existing =
        shownRef.current?.run === run && shownRef.current.query === searchQuery
          ? shownRef.current
          : null
      const preserve =
        existing?.match ??
        (searchQuery === restoredQuery && kept?.query === searchQuery ? kept.match : null)
      if (!existing) {
        navigationRef.current += 1
      }
      setRequest({
        run,
        query: searchQuery,
        start: preserve ?? nativeChatFindStartOnScreen(rootRef.current),
        restoreOnly: preserve !== null,
        offset: 0,
        navigationId: existing?.navigationId ?? navigationRef.current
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
      { query: submitted, ...(index !== undefined ? { index } : { start, offset }) },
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
          const cur = shownRef.current
          if (outcome.error !== 'superseded' || cur?.run !== run || cur.query !== submitted) {
            setFailed({ run, query: submitted })
          }
          return
        }
        setFailed(null)
        if (localNavigationRef.current !== localNavAtStart) {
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
      const cur = shownRef.current?.run === run ? shownRef.current : null
      setRequest((prev) =>
        prev?.run === run && prev.query === searchQuery
          ? {
              run,
              query: searchQuery,
              start: cur?.match ?? prev.start,
              offset: 0,
              navigationId: cur?.navigationId ?? prev.navigationId,
              restoreOnly: cur?.restoreOnly ?? prev.restoreOnly
            }
          : prev
      )
    }, CONTENT_REFRESH_MS)
    return () => clearTimeout(timer)
  }, [active, searchQuery, revision, request, run, settled])

  const step = useCallback(
    (delta: 1 | -1) => {
      const cur = shownRef.current
      if (!run || !cur || cur.run !== run || !cur.result.totalMatches) {
        return
      }
      const navigationId = ++navigationRef.current
      const local = stepNativeChatFindLocally(cur.result, cur.activeIndex, delta)
      if (local) {
        localNavigationRef.current += 1
        setShown({ ...cur, ...local, navigationId, restoreOnly: false })
      } else {
        setRequest({
          run,
          query: cur.query,
          start: cur.match ?? undefined,
          offset: delta,
          navigationId
        })
      }
    },
    [run]
  )

  const selectIndex = useCallback(
    (index: number) => {
      const cur = shownRef.current
      if (!run || !cur || cur.run !== run || !cur.result.totalMatches) {
        return
      }
      const total = cur.result.totalMatches
      const normalized = ((index % total) + total) % total
      const navigationId = ++navigationRef.current
      const local = stepNativeChatFindLocally(cur.result, normalized, 0)
      if (local) {
        localNavigationRef.current += 1
        setShown({ ...cur, ...local, navigationId, restoreOnly: false })
      } else {
        setRequest({ run, query: cur.query, offset: 0, index: normalized, navigationId })
      }
    },
    [run]
  )

  const showing = shown && shown.run === run && shown.query === searchQuery ? shown : null
  const target = useMemo(
    () =>
      showing?.match
        ? { ...showing.match, navigationId: showing.navigationId, restoreOnly: showing.restoreOnly }
        : null,
    [showing]
  )
  if (!active || (Boolean(searchQuery) && failed?.run === run && failed?.query === searchQuery)) {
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
