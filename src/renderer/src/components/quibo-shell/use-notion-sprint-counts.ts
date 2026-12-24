import { useEffect, useEffectEvent, useMemo } from 'react'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNotionTaskList } from '../task-page/notion/use-notion-tasks'
import { navCount, type QuiboNavCount } from './quibo-nav-counts'
import type { QuiboSprintCounts } from './quibo-shell-types'
import { NOTION_REFRESH_MS } from './quibo-org-notion'
import { countSprintTasks } from './quibo-sprint-counts'
import { buildTaskItems } from './quibo-task-items'
import { stateOfCategory } from './quibo-ticket-visibility'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'

export function useNotionSprintCounts(
  target: RuntimeClientTarget,
  { organisationId, showsTasks, unknown, checking }: ReturnType<typeof useQuiboOrgNotion>,
  lastSyncedAt: number | null,
  tickets: readonly QuiboEngineTicket[],
  /** What the Tasks screen lists; `tickets` may be of several computers. */
  snapshot: QuiboOrgSnapshot | null
): {
  counts: QuiboSprintCounts
  cardTitles: readonly string[]
  tasksCount: QuiboNavCount | undefined
  /** The last read of the cards worked; a connection alone says nothing about them. */
  notionSynced: boolean
} {
  const homeNotion = useNotionTaskList(target, null, '', {
    organisationId,
    enabled: showsTasks,
    refreshMs: NOTION_REFRESH_MS
  })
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
  const cards = useMemo(
    () => (showsTasks && !homeNotion.unmapped && !homeNotion.error ? homeNotion.tasks : []),
    [showsTasks, homeNotion.unmapped, homeNotion.error, homeNotion.tasks]
  )
  const counts = useMemo(() => countSprintTasks(buildTaskItems(cards, tickets)), [cards, tickets])
  const unfinished = useMemo(
    () =>
      buildTaskItems(cards, snapshot?.tickets ?? []).filter(
        ({ category }) => stateOfCategory(category) !== 'finished'
      ).length,
    [cards, snapshot?.tickets]
  )
  const tasksCount = navCount(unfinished, {
    loading: !snapshot || homeNotion.loading || checking,
    unread:
      (showsTasks && homeNotion.error !== null) ||
      (unknown && !checking) ||
      (snapshot !== null &&
        (!snapshot.online ||
          snapshot.error !== null ||
          Boolean(snapshot.unread?.includes('tickets'))))
  })
  return { counts, cardTitles, tasksCount, notionSynced: homeNotion.syncedAt !== null }
}
