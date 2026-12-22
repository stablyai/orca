import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BoardTicketStore } from './board-tickets'
import {
  columnForNotionTask,
  syncNotionToBoard,
  type NotionSyncClient,
  type NotionSyncTask
} from './notion-sync'

const task = (id: string, title: string, bucket: NotionSyncTask['bucket']): NotionSyncTask => ({
  id,
  title,
  url: `https://example.com/${id}`,
  status: null,
  bucket,
  assignees: [],
  priority: null,
  lastEditedTime: '2026-12-21T10:00:00.000Z'
})

function pagedClient(pages: NotionSyncTask[][]): NotionSyncClient {
  return {
    listTasks: async (cursor) => {
      const index = cursor ? Number(cursor) : 0
      return {
        tasks: pages[index],
        nextCursor: index + 1 < pages.length ? String(index + 1) : null
      }
    }
  }
}

describe('notion sync onto the board', () => {
  it.each([
    ['In review', 'in_progress', 'review'],
    ['NEEDS REVIEW', 'todo', 'review'],
    ['Review', null, 'review'],
    ['In progress', 'in_progress', 'in-progress'],
    ['Not started', 'todo', 'queued'],
    ['Done', 'done', 'done'],
    ['Backlog', null, 'queued'],
    [null, 'in_progress', 'in-progress'],
    [null, null, 'queued']
  ] as const)('puts status %s in group %s under %s', (status, bucket, column) => {
    expect(columnForNotionTask({ status, bucket })).toBe(column)
  })

  it('maps buckets to columns, follows pages and keeps ids stable on re-sync', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'quibo-board-')), 'tickets.json')
    const store = new BoardTicketStore(path)
    const native = store.createNative({ title: 'Write the README' })

    const first = await syncNotionToBoard(
      pagedClient([
        [task('a', 'Alpha', 'todo')],
        [task('b', 'Beta', 'in_progress'), task('c', 'Gamma', 'done')]
      ]),
      store
    )
    expect(first).toEqual({ added: 3, updated: 0 })

    const second = await syncNotionToBoard(
      pagedClient([[task('a', 'Alpha renamed', 'done')]]),
      store
    )
    expect(second).toEqual({ added: 0, updated: 1 })

    const reloaded = new BoardTicketStore(path).list()
    const byTitle = Object.fromEntries(reloaded.map((t) => [t.title, t]))
    expect(byTitle['Write the README'].id).toBe(native.id)
    expect(byTitle['Alpha renamed']).toMatchObject({ id: 'NT-2', column: 'done', source: 'notion' })
    expect(byTitle.Beta.column).toBe('in-progress')
    expect(byTitle.Gamma.column).toBe('done')
    expect(reloaded).toHaveLength(4)
    expect(readFileSync(path, 'utf8')).toContain('"nextNumber": 5')
  })
})
