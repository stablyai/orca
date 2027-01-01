import { expect, it } from 'vitest'
import type { LinearIssue } from '#shared/linear/issue-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import { useAppStore } from '@/store'

const list: TaskSourceContext = {
  kind: 'task-source',
  provider: 'linear',
  projectId: 'list',
  hostId: 'local'
}
const cardKey = `${getTaskSourceCacheScope({ ...list, projectId: 'card' })}::acme::i`
const issue = (title: string): LinearIssue => ({
  id: 'i',
  workspaceId: 'acme',
  identifier: 'ENG-1',
  title,
  url: '',
  state: { name: 'Todo', type: 'unstarted', color: '#999999' },
  team: { id: 't', name: 'Eng', key: 'ENG' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: ''
})
const cardReads = (title: string, fetchedAt: number) =>
  useAppStore.setState({ linearIssueCache: { [cardKey]: { data: issue(title), fetchedAt } } })
const cardTitle = () => useAppStore.getState().linearIssueCache[cardKey]?.data?.title
const save = (from: string, title: string) => {
  const answer = Promise.withResolvers<{ ok: boolean }>()
  const settled = writeLinearIssue(issue(from), { title }, list, () => answer.promise)
  return async () => {
    answer.resolve({ ok: true })
    await settled
  }
}

it("brings a saved title to the same host's workspace card, never over a newer one", async () => {
  cardReads('old', 1)
  const first = save('old', 'first')
  const second = save('first', 'second')
  await second()
  await first()
  expect(cardTitle()).toBe('second')

  const third = save('second', 'third')
  cardReads('changed by someone else', Number.MAX_SAFE_INTEGER)
  await third()
  expect(cardTitle()).toBe('changed by someone else')
})
