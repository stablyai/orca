import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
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

type QuiboTasksViewProps = {
  target: RuntimeClientTarget
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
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
  onOpenExternal,
  onRefreshEngine
}: QuiboTasksViewProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  // Fetch Notion tasks directly from the selected computer's runtime RPC.
  const notionList = useNotionTaskList(target, null, query)
  const preferNotion =
    Boolean(activeOrg?.name.toLowerCase().includes('learning heroes')) ||
    (!notionList.unmapped && notionList.tasks.length > 0)

  const useNotionSource = preferNotion && !notionList.unmapped && !notionList.error

  const items = useMemo<NormalizedTaskItem[]>(() => {
    if (useNotionSource) {
      return notionList.tasks.map(notionTaskToNormalized)
    }
    const engineTickets = snapshot?.tickets ?? []
    const q = query.trim().toLowerCase()
    const filtered = q
      ? engineTickets.filter(
          (t) => t.title.toLowerCase().includes(q) || t.cardId.toLowerCase().includes(q)
        )
      : engineTickets
    return filtered.map(engineTicketToNormalized)
  }, [useNotionSource, notionList.tasks, snapshot?.tickets, query])

  useEffect(() => {
    if (selectedId && !items.some((item) => item.id === selectedId)) {
      setSelectedId(items[0]?.id ?? null)
    } else if (!selectedId && items.length > 0) {
      setSelectedId(items[0].id)
    }
  }, [items, selectedId])

  const notionPageId =
    useNotionSource && selectedId && !selectedId.startsWith('engine:') ? selectedId : null
  const notionDetail = useNotionTaskDetail(target, null, notionPageId)

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId]
  )

  const preview = useMemo<TaskPreviewData>(() => {
    if (!selectedItem) {
      return { state: 'idle' }
    }
    if (useNotionSource) {
      if (!notionDetail.result) {
        return { state: 'loading', task: selectedItem }
      }
      if (!notionDetail.result.ok) {
        return {
          state: 'error',
          task: selectedItem,
          error: 'Could not load this ticket preview right now. Try refreshing.'
        }
      }
      return {
        state: 'ready',
        task: selectedItem,
        markdown: notionDetail.result.markdown || '_No description yet._',
        truncated: notionDetail.result.truncated
      }
    }
    const rawId = selectedItem.id.replace(/^engine:/, '')
    const ticket = snapshot?.tickets.find((t) => t.id === rawId)
    const sections: string[] = []
    if (ticket?.reason) {
      sections.push(`**Status note:** ${ticket.reason}`)
    }
    if (ticket?.body) {
      sections.push(ticket.body)
    }
    return {
      state: 'ready',
      task: selectedItem,
      markdown: sections.join('\n\n') || '_No description written for this ticket yet._'
    }
  }, [selectedItem, useNotionSource, notionDetail.result, snapshot?.tickets])

  const sourceLabel = useNotionSource
    ? notionList.dataSourceName || `Notion · ${activeOrg?.name ?? 'Tasks'}`
    : `Quibo Engine · ${activeOrg?.name ?? 'Tasks'}`

  const friendlyError =
    !useNotionSource && items.length === 0 && snapshot?.error ? snapshot.error : null

  return (
    <div
      data-testid="quibo-tasks-view"
      className="dark flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0b0c] text-[#ececef]"
    >
      <TaskSplitList
        title="Tasks"
        sourceLabel={sourceLabel}
        items={items}
        loading={useNotionSource ? notionList.loading : !snapshot}
        loadingMore={useNotionSource ? notionList.loadingMore : false}
        hasMore={useNotionSource ? Boolean(notionList.nextCursor) : false}
        error={friendlyError}
        query={query}
        onQueryChange={setQuery}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onReload={() => {
          if (useNotionSource) {
            notionList.reload()
          }
          onRefreshEngine()
        }}
        onLoadMore={useNotionSource ? notionList.loadMore : undefined}
        preview={preview}
        onClosePreview={() => setSelectedId(null)}
        onReloadPreview={useNotionSource ? notionDetail.reload : onRefreshEngine}
        onOpenExternal={onOpenExternal}
      />
    </div>
  )
}
