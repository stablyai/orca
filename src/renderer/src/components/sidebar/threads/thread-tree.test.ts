import { expect, it } from 'vitest'
import { THREADS } from '../../activity/sidebar/activity-inbox-v1-data-fixture'
import { linkThreads, listThreadRows } from './thread-tree'

const thread = (paneKey: string, latestTimestamp: number) => ({
  ...THREADS[0],
  paneKey,
  latestTimestamp
})
const list = (rows: ReturnType<typeof listThreadRows>) =>
  rows.map((row) => '-'.repeat(row.depth) + row.thread.paneKey)

it('nests across a thread the list leaves out, and keeps the held order at every level', () => {
  const parents = {
    worker: { id: 'hidden', at: 5 },
    hidden: { id: 'lead', at: 1 },
    helper: { id: 'lead', at: 9 }
  }
  const roots = linkThreads(
    [thread('other', 20), thread('lead', 10), thread('worker', 30), thread('helper', 1)],
    parents
  )
  const isCollapsed = () => false
  expect(list(listThreadRows(roots, ['lead', 'worker', 'helper', 'other'], isCollapsed))).toEqual([
    'lead',
    '-worker',
    '-helper',
    'other'
  ])
})

it('loses no thread when two hosts name each other as the parent', () => {
  const roots = linkThreads([thread('a', 2), thread('b', 1)], {
    a: { id: 'b', at: 1 },
    b: { id: 'a', at: 2 }
  })
  expect(list(listThreadRows(roots, ['b', 'a'], () => false))).toEqual(['b', '-a'])
})
