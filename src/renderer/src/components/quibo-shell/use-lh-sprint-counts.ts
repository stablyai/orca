import { useEffect, useEffectEvent, useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNotionTaskList } from '../task-page/notion/use-notion-tasks'
import type { QuiboSprintCounts } from './quibo-shell-types'
import { countSprintTasks } from './quibo-sprint-counts'

export function useLhSprintCounts(
  target: RuntimeClientTarget,
  orgName: string | undefined,
  notionConnected: boolean,
  lastSyncedAt: number | null
): QuiboSprintCounts | null {
  const isLearningHeroes = Boolean(orgName?.toLowerCase().includes('learning heroes'))
  const homeNotion = useNotionTaskList(target, null, '')
  const { loadMore } = homeNotion
  const reload = useEffectEvent(() => homeNotion.reload())
  const empty = homeNotion.tasks.length === 0 && !homeNotion.loading

  useEffect(() => {
    if (notionConnected && isLearningHeroes && empty) {
      reload()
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
    return countSprintTasks(homeNotion.tasks)
  }, [isLearningHeroes, homeNotion.unmapped, homeNotion.error, homeNotion.tasks])
}
