import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  QuiboEngineTicket,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { notionTaskToNormalized } from '../task-page/notion/notion-task-adapter'
import { useNotionTaskDetail, useNotionTaskList } from '../task-page/notion/use-notion-tasks'
import { TaskSplitList } from '../task-page/split-list/TaskSplitList'
import type {
  NormalizedStatusCategory,
  NormalizedTaskItem,
  TaskPreviewData
} from '../task-page/split-list/types'
import { Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { checkedHttpsUrl } from './quibo-https-url'
import { QuiboTicketDetail } from './QuiboTicketDetail'
import { taskLaunchTicket, type QuiboWorkItems } from './quibo-work-items'
import { QuiboLaunchTicketButton } from './QuiboLaunchTicketButton'
import { NO_TASK_SELECTION, resolveTaskSelection } from './quibo-task-selection'

type QuiboTasksViewProps = {
  target: RuntimeClientTarget
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
  workItems: QuiboWorkItems
  busyActionId: string | null
  actionNotice: string | null
  onLaunchTicket: (ticketId: string) => void
  onOpenExternal: (url: string) => void
  onRefreshEngine: () => void
}

function engineStatusCategory(status: string): NormalizedStatusCategory {
  if (status === 'running' || status === 'stopping') {
    return 'in_progress'
  }
  if (status === 'needs-approval' || status === 'needs-owner') {
    return 'in_review'
  }
  if (status === 'done') {
    return 'done'
  }
  if (status === 'cancelled') {
    return 'cancelled'
  }
  return 'todo'
}

function engineStatusLabel(status: string): string {
  const map: Record<string, string> = {
    open: 'Not started',
    waiting: 'Not started',
    running: 'In progress',
    stopping: 'In progress',
    'needs-approval': 'Needs approval',
    'needs-owner': 'Needs owner',
    done: 'Done',
    cancelled: 'Cancelled'
  }
  return map[status] ?? status
}

function engineTicketToNormalized(ticket: QuiboEngineTicket): NormalizedTaskItem {
  return {
    id: `engine:${ticket.id}`,
    source: 'native',
    title: `${ticket.cardId} · ${ticket.title}`,
    url: '',
    status: engineStatusLabel(ticket.status),
    category: engineStatusCategory(ticket.status),
    priority: ticket.workflowName,
    assignees: [],
    editedAt: ticket.updatedAt
  }
}

export function QuiboTasksView({
  target,
  activeOrg,
  snapshot,
  workItems,
  busyActionId,
  actionNotice,
  onLaunchTicket,
  onOpenExternal,
  onRefreshEngine
}: QuiboTasksViewProps): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState(NO_TASK_SELECTION)
  const selectedId = selection.id

  const isLearningHeroes = Boolean(activeOrg?.name.toLowerCase().includes('learning heroes'))

  // Fetch Notion tasks directly from the selected computer's runtime RPC.
  const notionList = useNotionTaskList(target, null, query)
  const { loadMore: loadMoreNotion } = notionList
  const useNotionSource = isLearningHeroes && !notionList.unmapped && !notionList.error

  // Auto-fetch page 2 when browsing the full board so ~87 tickets load immediately.
  useEffect(() => {
    if (
      useNotionSource &&
      !query.trim() &&
      notionList.tasks.length > 0 &&
      notionList.tasks.length < 100 &&
      Boolean(notionList.nextCursor) &&
      !notionList.loading &&
      !notionList.loadingMore
    ) {
      loadMoreNotion()
    }
  }, [
    useNotionSource,
    query,
    notionList.tasks.length,
    notionList.nextCursor,
    notionList.loading,
    notionList.loadingMore,
    loadMoreNotion
  ])

  const items = useMemo<NormalizedTaskItem[]>(() => {
    const q = query.trim().toLowerCase()
    const engineTickets = (snapshot?.tickets ?? []).filter(
      (ticket) =>
        !q || ticket.title.toLowerCase().includes(q) || ticket.cardId.toLowerCase().includes(q)
    )
    const normalizedEngine = engineTickets.map(engineTicketToNormalized)

    if (!useNotionSource) {
      return normalizedEngine
    }
    const normalizedNotion = notionList.tasks.map(notionTaskToNormalized)
    const seenTitles = new Set(normalizedNotion.map((task) => task.title.trim().toLowerCase()))
    const extraEngine = normalizedEngine.filter((item) => {
      const bare = item.title
        .replace(/^[^·]+·\s*/, '')
        .trim()
        .toLowerCase()
      return !seenTitles.has(item.title.trim().toLowerCase()) && !seenTitles.has(bare)
    })
    return [...normalizedNotion, ...extraEngine]
  }, [useNotionSource, notionList.tasks, snapshot?.tickets, query])

  // Why: stored, not only derived, so a poll that reorders the list keeps the current ticket open.
  const resolvedSelection = resolveTaskSelection(
    items,
    selection,
    useNotionSource && notionList.tasks.length > 0
  )
  if (resolvedSelection !== selection) {
    setSelection(resolvedSelection)
  }

  const notionPageId =
    useNotionSource && selectedId && !selectedId.startsWith('engine:') ? selectedId : null
  const notionDetail = useNotionTaskDetail(target, null, notionPageId)

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId]
  )

  const selectedTicket = selectedId?.startsWith('engine:')
    ? snapshot?.tickets.find((ticket) => `engine:${ticket.id}` === selectedId)
    : undefined

  const [openTicketId, setOpenTicketId] = useState<string | null>(null)
  // A Notion card and its engine ticket share a title; the list shows only the card.
  const engineTicket =
    selectedTicket ??
    snapshot?.tickets.find(
      ({ title }) => title.trim().toLowerCase() === selectedItem?.title.trim().toLowerCase()
    )
  const openTicket = openTicketId ? taskLaunchTicket(workItems, openTicketId) : null

  const preview = useMemo<TaskPreviewData>(() => {
    if (!selectedItem) {
      return { state: 'idle' }
    }
    if (useNotionSource && !selectedItem.id.startsWith('engine:')) {
      if (!notionDetail.result) {
        return { state: 'loading', task: selectedItem }
      }
      if (!notionDetail.result.ok) {
        return {
          state: 'error',
          task: selectedItem,
          error: t(
            'quibo.shell.tasks.previewError',
            'Could not load this ticket preview right now. Try refreshing.'
          )
        }
      }
      return {
        state: 'ready',
        task: selectedItem,
        markdown:
          notionDetail.result.markdown ||
          `_${t('quibo.shell.tasks.noDescription', 'No description yet.')}_`,
        truncated: notionDetail.result.truncated
      }
    }
    const sections: string[] = []
    if (selectedTicket?.reason) {
      sections.push(
        `**${t('quibo.shell.tasks.statusNote', 'Status note:')}** ${selectedTicket.reason}`
      )
    }
    if (selectedTicket?.body) {
      sections.push(selectedTicket.body)
    }
    return {
      state: 'ready',
      task: selectedItem,
      markdown:
        sections.join('\n\n') ||
        `_${t('quibo.shell.tasks.noTicketDescription', 'No description written for this ticket yet.')}_`
    }
  }, [selectedItem, useNotionSource, notionDetail.result, selectedTicket, t])

  const sourceLabel = useNotionSource
    ? notionList.dataSourceName ||
      `Notion · ${activeOrg?.name ?? t('quibo.shell.nav.tasks', 'Tasks')}`
    : `Quibo Engine · ${activeOrg?.name ?? t('quibo.shell.nav.tasks', 'Tasks')}`

  const listLoading = useNotionSource ? notionList.loading : !snapshot

  const friendlyError =
    !useNotionSource && items.length === 0 && snapshot?.error ? snapshot.error : null

  if (openTicket) {
    return (
      <QuiboTicketDetail
        key={openTicket.key}
        ticket={openTicket}
        status={engineStatusLabel(openTicket.status)}
        prUrl={checkedHttpsUrl(openTicket.facts?.prUrl)}
        onOpenUrl={onOpenExternal}
        onBack={() => setOpenTicketId(null)}
      />
    )
  }

  return (
    <div
      data-testid="quibo-tasks-view"
      aria-busy={listLoading || undefined}
      className="dark flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0b0c] text-[#ececef]"
    >
      {actionNotice ? (
        <div
          role="status"
          className="m-2 rounded-lg border border-border bg-card px-3.5 py-2 text-xs text-card-foreground"
        >
          {actionNotice}
        </div>
      ) : null}
      <TaskSplitList
        title={t('quibo.shell.nav.tasks', 'Tasks')}
        sourceLabel={sourceLabel}
        items={items}
        loading={listLoading}
        loadingMore={useNotionSource ? notionList.loadingMore : false}
        hasMore={useNotionSource ? Boolean(notionList.nextCursor) : false}
        error={friendlyError}
        query={query}
        onQueryChange={setQuery}
        selectedId={selectedId}
        onSelect={(id) => setSelection({ id, picked: true })}
        onReload={() => {
          if (useNotionSource) {
            notionList.reload()
          }
          onRefreshEngine()
        }}
        onLoadMore={useNotionSource ? notionList.loadMore : undefined}
        preview={preview}
        previewAction={
          <>
            {engineTicket ? (
              <Button
                variant="outline"
                size="xs"
                className="h-7"
                onClick={() => setOpenTicketId(engineTicket.id)}
              >
                <Workflow className="size-3" />
                {t('quibo.ticket.tabChanges', 'Changes')}
              </Button>
            ) : null}
            {selectedTicket ? (
              <QuiboLaunchTicketButton
                ticket={selectedTicket}
                actorRole={snapshot?.actorRole ?? null}
                busyActionId={busyActionId}
                onLaunch={onLaunchTicket}
              />
            ) : null}
          </>
        }
        onClosePreview={() => setSelection(NO_TASK_SELECTION)}
        onReloadPreview={useNotionSource ? notionDetail.reload : onRefreshEngine}
        onOpenExternal={onOpenExternal}
      />
    </div>
  )
}
