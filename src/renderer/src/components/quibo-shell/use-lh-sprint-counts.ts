import { useEffect, useMemo, useRef } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNotionTaskList } from '../task-page/notion/use-notion-tasks'
import type { QuiboSprintCounts } from './quibo-shell-types'

export function useLhSprintCounts(
  target: RuntimeClientTarget,
  orgName: string | undefined,
  notionConnected: boolean,
  lastSyncedAt: number | null
): QuiboSprintCounts | null {
  const isLearningHeroes = Boolean(orgName?.toLowerCase().includes('learning heroes'))
  const homeNotion = useNotionTaskList(target, null, '')
  const { loadMore } = homeNotion
  const reloadRef = useRef(homeNotion.reload)
  reloadRef.current = homeNotion.reload
  const empty = homeNotion.tasks.length === 0 && !homeNotion.loading

  useEffect(() => {
    if (notionConnected && isLearningHeroes && empty) {
      reloadRef.current()
    }
  }, [notionConnected, isLearningHeroes, empty, lastSyncedAt])

  useEffect(() => {
    if (
      isLearningHeroes &&
      !homeNotion.unmapped &&
      !homeNotion.error &&
      homeNotion.tasks.length > 0 &&
      homeNotion.tasks.length < 100 &&
      Boolean(homeNotion.nextCursor) &&
      !homeNotion.loading &&
      !homeNotion.loadingMore
    ) {
      loadMore()
    }
  }, [
    isLearningHeroes,
    homeNotion.unmapped,
    homeNotion.error,
    homeNotion.tasks.length,
    homeNotion.nextCursor,
    homeNotion.loading,
    homeNotion.loadingMore,
    loadMore
  ])

  return useMemo<QuiboSprintCounts | null>(() => {
    if (
      !isLearningHeroes ||
      homeNotion.unmapped ||
      homeNotion.error ||
      homeNotion.tasks.length === 0
    ) {
      return null
    }
    let inProgress = 0
    let review = 0
    let notStarted = 0
    let done = 0
    for (const task of homeNotion.tasks) {
      if (task.bucket === 'in_progress') {
        inProgress += 1
      } else if (task.bucket === 'done') {
        done += 1
      } else if (task.status?.toLowerCase().includes('review')) {
        review += 1
      } else {
        notStarted += 1
      }
    }
    return { total: homeNotion.tasks.length, inProgress, review, notStarted, done }
  }, [isLearningHeroes, homeNotion.unmapped, homeNotion.error, homeNotion.tasks])
}
