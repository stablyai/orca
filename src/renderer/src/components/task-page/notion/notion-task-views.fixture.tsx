import { defineFixture } from '@/component-fixtures/component-fixture'
import type { NotionTask } from '../../../../../shared/notion/notion-tasks'
import { NotionTaskDetail } from './NotionTaskDetail'
import { NotionTaskList } from './NotionTaskList'

const TASKS: NotionTask[] = [
  {
    id: 'page-1',
    title: 'Sample task: tidy the onboarding checklist',
    url: 'https://example.invalid/page-1',
    status: 'In progress',
    bucket: 'in_progress',
    assignees: ['Sample Person'],
    priority: 'High',
    lastEditedTime: null
  },
  {
    id: 'page-2',
    title: 'Sample task with a much longer title that has to truncate inside a narrow list row',
    url: 'https://example.invalid/page-2',
    status: 'Done',
    bucket: 'done',
    assignees: [],
    priority: null,
    lastEditedTime: null
  }
]

export const list = defineFixture({
  width: 720,
  render: () => (
    <NotionTaskList
      list={{
        loading: false,
        loadingMore: false,
        tasks: TASKS,
        dataSourceName: 'Sample tasks',
        nextCursor: 'more',
        error: 'Notion is rate limiting requests. Try again in a moment.',
        unmapped: false,
        syncedAt: null
      }}
      query=""
      onQueryChange={() => {}}
      onOpen={() => {}}
      onReload={() => {}}
      onLoadMore={() => {}}
    />
  )
})

export const detail = defineFixture({
  width: 720,
  render: () => (
    <NotionTaskDetail
      onStartWorkspace={() => {}}
      result={{
        ok: true,
        task: TASKS[0],
        markdown: '## Goal\n\nSample page body.\n\n- [x] First step\n- [ ] Second step',
        truncated: true,
        statusControl: {
          currentOptionId: 'sample-doing',
          options: [
            { id: 'sample-todo', name: 'Not started', bucket: 'todo' },
            { id: 'sample-doing', name: 'In progress', bucket: 'in_progress' },
            { id: 'sample-done', name: 'Done', bucket: 'done' }
          ]
        }
      }}
      onBack={() => {}}
      onReload={() => {}}
      onOpenExternal={() => {}}
      onStatusChange={() => {}}
      onComment={async () => true}
    />
  )
})
