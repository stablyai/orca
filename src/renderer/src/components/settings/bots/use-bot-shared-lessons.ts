import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { BotSharedLesson } from '#shared/bots/lessons/bot-shared-lesson'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import { refreshBotHost } from '@/lib/bot-catalog'
import {
  readBotHostListFailed,
  readBotHostListed,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { callBotRpc, ownBotHost } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import {
  addBusyLessonId,
  createLatestRequestGuard,
  removeBusyLessonId,
  resolveBotCatalogLoadStatus,
  shouldShowSharedLessonsInitialLoading,
  upsertSharedLesson,
  type BotCatalogLoadStatus,
  type BotSharedLessonDraft
} from './bot-shared-lessons-state'

const readLocalBotsListed = (): boolean => readBotHostListed(LOCAL_EXECUTION_HOST_ID)
const readLocalBotsFailed = (): boolean => readBotHostListFailed(LOCAL_EXECUTION_HOST_ID)

async function executeBotHostRefresh(): Promise<void> {
  try {
    await refreshBotHost(LOCAL_EXECUTION_HOST_ID)
  } catch {
    // The bot catalog snapshot marks failed reads via markBotsListFailed.
  }
}

export function useLocalBotCatalogStatus(): {
  status: BotCatalogLoadStatus
  retry: () => void
} {
  const listed = useSyncExternalStore(
    subscribeToBotChanges,
    readLocalBotsListed,
    readLocalBotsListed
  )
  const failed = useSyncExternalStore(
    subscribeToBotChanges,
    readLocalBotsFailed,
    readLocalBotsFailed
  )
  const [retrying, setRetrying] = useState(false)
  const mountedRef = useRef(true)
  const retryingRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const retry = useCallback(() => {
    if (retryingRef.current) {
      return
    }
    retryingRef.current = true
    setRetrying(true)
    void executeBotHostRefresh().then(() => {
      retryingRef.current = false
      if (mountedRef.current) {
        setRetrying(false)
      }
    })
  }, [])

  return {
    status: resolveBotCatalogLoadStatus(listed, failed, retrying),
    retry
  }
}

type BotSharedLessonsController = {
  lessons: readonly BotSharedLesson[]
  loading: boolean
  refreshing: boolean
  error: string | null
  busyIds: ReadonlySet<string>
  reload: () => void
  approve: (lessonId: string, draft: BotSharedLessonDraft) => Promise<boolean>
  decline: (lessonId: string) => Promise<boolean>
  update: (lessonId: string, draft: BotSharedLessonDraft) => Promise<boolean>
  withdraw: (lessonId: string) => Promise<boolean>
}

async function executeSharedLessonMutation(
  action: () => Promise<{ lesson: BotSharedLesson }>
): Promise<{ ok: true; lesson: BotSharedLesson } | { ok: false; error: string }> {
  try {
    const { lesson } = await action()
    return { ok: true, lesson }
  } catch (failure) {
    return { ok: false, error: errorMessage(failure) }
  }
}

export function useBotSharedLessons(enabled: boolean): BotSharedLessonsController {
  const [lessons, setLessons] = useState<BotSharedLesson[]>([])
  const [loading, setLoading] = useState(enabled)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  const guardRef = useRef(createLatestRequestGuard())
  const mountedRef = useRef(true)
  const hasLoadedRef = useRef(false)
  const busyIdsRef = useRef<Set<string>>(new Set())

  const load = useCallback((userTriggered: boolean) => {
    const token = guardRef.current.next()
    if (userTriggered) {
      if (hasLoadedRef.current) {
        setRefreshing(true)
      } else {
        setLoading(true)
      }
    }
    void callBotRpc(ownBotHost(), 'bots.lessons.list', {})
      .then((result) => {
        if (!guardRef.current.isCurrent(token)) {
          return
        }
        hasLoadedRef.current = true
        setHasLoaded(true)
        setLessons(result.lessons)
        setError(null)
        setLoading(false)
        setRefreshing(false)
      })
      .catch((failure: unknown) => {
        if (!guardRef.current.isCurrent(token)) {
          return
        }
        setError(errorMessage(failure))
        setLoading(false)
        setRefreshing(false)
      })
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const guard = createLatestRequestGuard()
    guardRef.current = guard
    if (!enabled) {
      return () => {
        mountedRef.current = false
        guard.dispose()
      }
    }
    load(false)
    const unsubscribe = onBotsChanged(() => load(false), LOCAL_EXECUTION_HOST_ID, {
      kinds: ['lessons', 'bot']
    })
    return () => {
      mountedRef.current = false
      unsubscribe()
      guard.dispose()
    }
  }, [enabled, load])

  const runMutation = useCallback(
    async (
      lessonId: string,
      action: () => Promise<{ lesson: BotSharedLesson }>
    ): Promise<boolean> => {
      if (busyIdsRef.current.has(lessonId)) {
        return false
      }
      busyIdsRef.current.add(lessonId)
      setBusyIds((current) => addBusyLessonId(current, lessonId))
      const outcome = await executeSharedLessonMutation(action)
      busyIdsRef.current.delete(lessonId)
      if (!mountedRef.current) {
        return false
      }
      setBusyIds((current) => removeBusyLessonId(current, lessonId))
      if (!outcome.ok) {
        setError(outcome.error)
        return false
      }
      setLessons((current) => upsertSharedLesson(current, outcome.lesson))
      setError(null)
      return true
    },
    []
  )

  const approve = useCallback(
    (lessonId: string, draft: BotSharedLessonDraft) =>
      runMutation(lessonId, () =>
        callBotRpc(ownBotHost(), 'bots.lessons.approve', {
          lessonId,
          title: draft.title.trim(),
          whenToUse: draft.whenToUse.trim(),
          body: draft.body.trim(),
          targetBotIds: draft.targetBotIds
        })
      ),
    [runMutation]
  )

  const decline = useCallback(
    (lessonId: string) =>
      runMutation(lessonId, () => callBotRpc(ownBotHost(), 'bots.lessons.decline', { lessonId })),
    [runMutation]
  )

  const update = useCallback(
    (lessonId: string, draft: BotSharedLessonDraft) =>
      runMutation(lessonId, () =>
        callBotRpc(ownBotHost(), 'bots.lessons.update', {
          lessonId,
          title: draft.title.trim(),
          whenToUse: draft.whenToUse.trim(),
          body: draft.body.trim(),
          targetBotIds: draft.targetBotIds
        })
      ),
    [runMutation]
  )

  const withdraw = useCallback(
    (lessonId: string) =>
      runMutation(lessonId, () => callBotRpc(ownBotHost(), 'bots.lessons.withdraw', { lessonId })),
    [runMutation]
  )

  const reload = useCallback(() => {
    if (enabled) {
      load(true)
    }
  }, [enabled, load])

  return {
    lessons,
    loading: shouldShowSharedLessonsInitialLoading(loading, hasLoaded),
    refreshing,
    error,
    busyIds,
    reload,
    approve,
    decline,
    update,
    withdraw
  }
}
