import { describe, expect, it } from 'vitest'
import type { NotionListTasksResult, NotionTask } from '../../../../../shared/notion/notion-tasks'
import { refreshNotionTaskPages } from './refresh-notion-task-pages'

const task = (id: string): NotionTask => ({
  id,
  title: id,
  url: '',
  status: null,
  bucket: null,
  assignees: [],
  priority: null,
  lastEditedTime: null
})
const page = (ids: string[], nextCursor: string | null): NotionListTasksResult => ({
  ok: true,
  dataSourceName: 'Tasks',
  tasks: ids.map(task),
  nextCursor
})
const reader = (pages: Record<string, NotionListTasksResult>) => async (cursor: string | null) =>
  pages[cursor ?? 'first'] ?? { ok: false as const, error: 'No such page' }

describe('refreshNotionTaskPages', () => {
  it('reads as many tasks as are shown, and nothing when one page fails', async () => {
    const pages = { first: page(['a', 'b'], '2'), 2: page(['c', 'd'], '3') }
    const three = await refreshNotionTaskPages(reader(pages), 3)
    expect([three?.tasks.map(({ id }) => id), three?.nextCursor]).toEqual([
      ['a', 'b', 'c', 'd'],
      '3'
    ])
    expect(await refreshNotionTaskPages(reader(pages), 5)).toBeNull()
  })
})
