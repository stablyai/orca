import { useMemo } from 'react'
import type { NotionGetTaskResult, NotionTask } from '../../../../../shared/notion/notion-tasks'
import type { NotionTaskListState } from './use-notion-tasks'
import { notionTaskToNormalized } from './notion-task-adapter'
import { TaskSplitList } from '../split-list/TaskSplitList'
import type { TaskPreviewData } from '../split-list/types'
import { useTranslate } from '@/i18n/use-translate'

export function NotionTaskList({
  list,
  query,
  onQueryChange,
  onOpen,
  onReload,
  onLoadMore,
  selectedId = null,
  onSelect,
  previewResult = null,
  onClosePreview,
  onReloadPreview,
  onOpenExternal,
  onStartWorkspace
}: {
  list: NotionTaskListState
  query: string
  onQueryChange: (query: string) => void
  onOpen: (pageId: string) => void
  onReload: () => void
  onLoadMore: () => void
  selectedId?: string | null
  onSelect?: (pageId: string) => void
  previewResult?: NotionGetTaskResult | null
  onClosePreview?: () => void
  onReloadPreview?: () => void
  onOpenExternal?: (url: string) => void
  onStartWorkspace?: (task: NotionTask) => void
}): React.JSX.Element {
  const t = useTranslate()
  const normalizedItems = useMemo(() => list.tasks.map(notionTaskToNormalized), [list.tasks])
  const taskById = useMemo(() => new Map(list.tasks.map((task) => [task.id, task])), [list.tasks])

  const preview: TaskPreviewData = useMemo(() => {
    if (!selectedId) {
      return { state: 'idle' }
    }
    const raw = taskById.get(selectedId)
    const fallbackTask = raw
      ? notionTaskToNormalized(raw)
      : previewResult?.ok
        ? notionTaskToNormalized(previewResult.task)
        : null
    if (!fallbackTask) {
      return { state: 'idle' }
    }
    if (!previewResult) {
      return { state: 'loading', task: fallbackTask }
    }
    if (!previewResult.ok) {
      return { state: 'error', task: fallbackTask, error: previewResult.error }
    }
    return {
      state: 'ready',
      task: notionTaskToNormalized(previewResult.task),
      markdown: previewResult.markdown,
      truncated: previewResult.truncated
    }
  }, [selectedId, taskById, previewResult])

  return (
    <TaskSplitList
      title={list.dataSourceName || t('auto.components.TaskPage.notionTasks', 'Notion tasks')}
      sourceLabel="Notion"
      items={normalizedItems}
      loading={list.loading}
      loadingMore={list.loadingMore}
      hasMore={Boolean(list.nextCursor)}
      error={list.error}
      query={query}
      onQueryChange={onQueryChange}
      selectedId={selectedId}
      onSelect={(id) => (onSelect ? onSelect(id) : onOpen(id))}
      onOpenFull={onOpen}
      onReload={onReload}
      onLoadMore={onLoadMore}
      preview={preview}
      onClosePreview={onClosePreview}
      onReloadPreview={onReloadPreview}
      onOpenExternal={(url) => onOpenExternal?.(url)}
      onStartWorkspace={
        onStartWorkspace
          ? (item) => {
              const raw = taskById.get(item.id)
              if (raw) {
                onStartWorkspace(raw)
              }
            }
          : undefined
      }
    />
  )
}
