import { expect, it } from 'vitest'
import { taskStreamKey } from '../../screen-state/task-query-storage'
import { otherSourceItems } from '../../task-list/task-entries'
import {
  queryMatchesRemovedState,
  taskItemStateBucket
} from '../../task-list/task-stream-state-match'
import { taskStreams } from '../../task-list/task-streams'
import type { TaskState, TasksTab } from '../../task-list/task-view'
import { createGiteaTask } from './mobile-gitea-task-source'

const repo = { id: 'web', displayName: 'web', path: '/web' }

const pull = (number: number, state: 'open' | 'closed' | 'merged') =>
  createGiteaTask(repo, {
    id: number,
    type: 'pull',
    number,
    title: '',
    state,
    url: `https://git.example/acme/web/pulls/${number}`,
    updatedAt: '2026-01-02T00:00:00Z'
  })

const streams = (tab: TasksTab, state: TaskState = 'open') =>
  taskStreams({
    tab,
    state,
    sources: ['gitea'],
    searchText: '',
    repoKey: 'web',
    gitlabInbox: null,
    jiraSite: null,
    linearWorkspace: null,
    linearTeamKey: ''
  })

it('tells merged pull requests from closed ones, which Gitea lists together', () => {
  const items = [pull(1, 'closed'), pull(2, 'merged'), pull(3, 'open')]
  const shown = (state: TaskState) =>
    otherSourceItems(
      streams('prs', state).map((stream) => ({ ...stream, items })),
      'prs',
      state
    ).map((item) => item.key)

  expect(shown('closed')).toEqual(['gitea:web:pr:1'])
  expect(shown('merged')).toEqual(['gitea:web:pr:2'])
  expect(shown('open')).toEqual(['gitea:web:pr:3'])
})

it('drops a closed item from open lists and keeps it in closed ones', () => {
  const left = taskItemStateBucket(pull(3, 'open'))
  const drops = (tab: TasksTab, state?: TaskState) =>
    streams(tab, state).map((stream) =>
      queryMatchesRemovedState(taskStreamKey('host', stream.params), left)
    )

  expect(drops('for-you')).toEqual([true, true])
  expect(drops('prs', 'open')).toEqual([true])
  expect(drops('prs', 'closed')).toEqual([false])
})
