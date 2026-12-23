import { useEffect, useEffectEvent, useMemo } from 'react'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNotionTaskList } from '../task-page/notion/use-notion-tasks'
import type { QuiboOrgNotion } from './quibo-org-notion'
import type { QuiboSprintCounts } from './quibo-shell-types'
import { countSprintTasks } from './quibo-sprint-counts'
import { buildTaskItems } from './quibo-task-items'

export function useNotionSprintCounts(
  target: RuntimeClientTarget,
  { organisationId, showsTasks }: QuiboOrgNotion,
  lastSyncedAt: number | null,
  tickets: readonly QuiboEngineTicket[]
): { counts: QuiboSprintCounts; cardTitles: readonly string[] } {
  const homeNotion = useNotionTaskList(target, null, '', { organisationId, enabled: showsTasks })
  const { loadMore } = homeNotion
  const reload = useEffectEvent(() => homeNotion.reload())
  const empty = homeNotion.tasks.length === 0 && !homeNotion.loading

  useEffect(() => {
    if (showsTasks && empty) {
      reload()
    }
  }, [showsTasks, empty, lastSyncedAt])

  useEffect(() => {
    if (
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
    homeNotion.unmapped,
    homeNotion.error,
    homeNotion.tasks.length,
    homeNotion.nextCursor,
    homeNotion.loading,
    homeNotion.loadingMore,
    loadMore
  ])

  const cardTitles = useMemo(() => homeNotion.tasks.map(({ title }) => title), [homeNotion.tasks])
  const counts = useMemo(() => {
    const cards = showsTasks && !homeNotion.unmapped && !homeNotion.error ? homeNotion.tasks : []
    return countSprintTasks(buildTaskItems(cards, tickets))
  }, [showsTasks, homeNotion.unmapped, homeNotion.error, homeNotion.tasks, tickets])
  return { counts, cardTitles }
}
