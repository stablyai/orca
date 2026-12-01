import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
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
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { isTextSearchQueryTooLarge } from '@/lib/text-search/text-match-ranges'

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
type Shown = Pick<Request, 'run' | 'query' | 'navigationId' | 'restoreOnly'> &
  Pick<NativeChatFindResult, 'activeIndex' | 'match'> & { result: NativeChatFindResult }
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
  const { run, revision } = search ?? {}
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
  const windowVisible = useSyncExternalStore(subscribeWindowParkVisibility, getWindowParkVisible)
  const seenRevisionRef = useRef(revision)
  const matches = request?.run === run && request?.query === searchQuery ? request : null
  const refreshRevision = matches ? revision : undefined
  const prepareRun = useEffectEvent(() => {
    seenRevisionRef.current = revision
  })
  const scheduleRequest = useEffectEvent(() => {
    if (!run) {
      return
    }
    const current = shownRef.current
    const shown = current?.run === run && current.query === searchQuery ? current : null
    if (matches) {
      setRequest({
        ...matches,
        start: shown?.match ?? matches.start,
        index: undefined,
        offset: 0,
        navigationId: shown?.navigationId ?? matches.navigationId,
        restoreOnly: shown?.restoreOnly ?? matches.restoreOnly
      })
      return
    }
    const kept = keptMatchRef.current
    const preserve =
      shown?.match ??
      (searchQuery === restoredQuery && kept?.query === searchQuery ? kept.match : null)
    setRequest({
      run,
      query: searchQuery,
      start: preserve ?? nativeChatFindStartOnScreen(rootRef.current),
      restoreOnly: preserve !== null,
      offset: 0,
      navigationId: shown?.navigationId ?? ++navigationRef.current
    })
  })
  useEffect(() => {
    if (
      !active ||
      !windowVisible ||
      !searchQuery ||
      (matches && (matches !== settled || seenRevisionRef.current === refreshRevision))
    ) {
      return
    }
    const timer = setTimeout(
      () => scheduleRequest(),
      matches ? CONTENT_REFRESH_MS : QUERY_DEBOUNCE_MS
    )
    return () => clearTimeout(timer)
  }, [active, matches, restoredQuery, refreshRevision, run, searchQuery, settled, windowVisible])
  useEffect(() => {
    if (!active || !windowVisible || !matches || matches === settled || !getWindowParkVisible()) {
      return
    }
    const request = matches
    prepareRun()
    const controller = new AbortController()
    const { query: submitted, start, offset, index } = request
    const localNavAtStart = localNavigationRef.current
    void request
      .run(
        { query: submitted, ...(index === undefined ? { start, offset } : { index }) },
        controller.signal
      )
      .catch((): NativeChatFindOutcome => ({ error: 'failed' }))
      .then((outcome) => {
        if (controller.signal.aborted) {
          return
        }
        setSettled(request)
        const { run } = request
        if ('unsupported' in outcome) {
          setUnsupportedRun(() => run)
        } else if ('error' in outcome) {
          const cur = shownRef.current
          if (outcome.error !== 'superseded' || cur?.run !== run || cur.query !== submitted) {
            setFailed({ run, query: submitted })
          }
        } else {
          setFailed(null)
          if (localNavigationRef.current !== localNavAtStart) {
            seenRevisionRef.current = null
          } else {
            setShown({
              ...request,
              activeIndex: outcome.activeIndex,
              match: outcome.match,
              result: outcome
            })
          }
        }
      })
    return () => controller.abort()
  }, [active, matches, settled, windowVisible])
  const navigate = useCallback(
    (selection: { offset: 1 | -1 } | { index: number }) => {
      const cur = shownRef.current
      const total = cur?.result.totalMatches
      if (!run || cur?.run !== run || !total) {
        return
      }
      const navigationId = ++navigationRef.current
      const indexed = 'index' in selection
      const wanted = indexed ? ((selection.index % total) + total) % total : cur.activeIndex
      const offset = indexed ? 0 : selection.offset
      const local = stepNativeChatFindLocally(cur.result, wanted, offset)
      if (local) {
        localNavigationRef.current += 1
        setShown({ ...cur, ...local, navigationId, restoreOnly: false })
      } else {
        setRequest({
          run,
          query: cur.query,
          offset,
          navigationId,
          ...(indexed ? { index: wanted } : { start: cur.match ?? undefined })
        })
      }
    },
    [run]
  )
  const showing = shown?.run === run && shown?.query === searchQuery ? shown : null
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
    step: (offset) => navigate({ offset }),
    selectIndex: (index) => navigate({ index })
  }
}
