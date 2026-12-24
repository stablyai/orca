import { useEffect, useMemo, useState } from 'react'
import type { QuiboOrgSnapshot } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNotionTaskList } from '../task-page/notion/use-notion-tasks'
import type { QuiboTaskSource } from './QuiboTaskSourceBar'
import { buildTaskItems } from './quibo-task-items'
import { NOTION_REFRESH_MS } from './quibo-org-notion'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'

const AUTO_LOADED_CARDS = 100

/** One organisation's tickets from every source it really has, and how each source is doing. */
export function useQuiboTaskList(
  target: RuntimeClientTarget,
  notion: ReturnType<typeof useQuiboOrgNotion>,
  snapshot: QuiboOrgSnapshot | null
) {
  const [query, setQuery] = useState('')
  const cards = useNotionTaskList(target, null, query, {
    organisationId: notion.organisationId,
    enabled: notion.showsTasks,
    refreshMs: NOTION_REFRESH_MS
  })
  const { tasks, loadMore } = cards
  const fromNotion = notion.showsTasks && !cards.unmapped && !cards.error

  const wantsMore =
    fromNotion &&
    !query.trim() &&
    tasks.length > 0 &&
    tasks.length < AUTO_LOADED_CARDS &&
    Boolean(cards.nextCursor) &&
    !cards.loading &&
    !cards.loadingMore
  useEffect(() => {
    if (wantsMore) {
      loadMore()
    }
  }, [wantsMore, loadMore])

  const tickets = snapshot?.tickets
  const items = useMemo(
    () => buildTaskItems(fromNotion ? tasks : [], tickets ?? []),
    [fromNotion, tasks, tickets]
  )

  const notionError = cards.unmapped ? null : cards.error
  const engineError = snapshot?.error ?? null
  const engineFailed =
    snapshot !== null &&
    (!snapshot.online || engineError !== null || Boolean(snapshot.unread?.includes('tickets')))

  const sources: QuiboTaskSource[] = []
  if (notion.showsTasks) {
    sources.push({
      id: 'notion',
      detail: cards.dataSourceName ?? null,
      state: cards.unmapped
        ? { kind: 'no-database' }
        : notionError
          ? { kind: 'error' }
          : cards.loading || cards.loadingMore
            ? { kind: 'syncing' }
            : { kind: 'synced', at: cards.syncedAt }
    })
  } else if (notion.unknown && !notion.checking) {
    sources.push({ id: 'notion', detail: null, state: { kind: 'unknown' } })
  }
  sources.push({
    id: 'engine',
    detail: null,
    state: !snapshot
      ? { kind: 'syncing' }
      : engineFailed
        ? { kind: 'error' }
        : { kind: 'synced', at: snapshot.syncedAt }
  })

  return {
    query,
    setQuery,
    items,
    cards,
    fromNotion,
    sources,
    notionError,
    engineError,
    engineFailed,
    loading: fromNotion ? cards.loading : !snapshot
  }
}
