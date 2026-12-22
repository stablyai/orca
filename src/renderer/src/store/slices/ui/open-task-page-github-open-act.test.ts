// Each user open of a GitHub item, even of the one already shown, is a new act its dialog wakes for once (E9).
import { expect, it, vi } from 'vitest'

vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({ isMainWindow: () => true }))

import { createUiTaskActions } from './ui-slice-task-actions'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

function setup() {
  let state: Record<string, unknown> = {
    worktreeNavHistory: [],
    worktreeNavHistoryIndex: -1,
    recordViewVisit: () => {},
    recordFeatureInteraction: () => {},
    recordTaskOpenAct: () => {},
    activeView: 'terminal',
    taskPageData: {},
    settings: { defaultTaskSource: 'github' },
    taskResumeState: { githubMode: 'project' }
  }
  const set = (update: unknown) => {
    const patch = typeof update === 'function' ? update(state) : update
    state = { ...state, ...patch }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openTaskPage reads and writes only the fields above.
  const actions = createUiTaskActions(set as never, (() => state) as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openTaskPage only carries the item through.
  const issue = { id: 'issue-12', type: 'issue', number: 12, repoId: 'repo-a' } as GitHubWorkItem
  return { actions, issue, read: () => state, leaveTasks: () => set({ activeView: 'terminal' }) }
}

it('stamps a new open act on every open of a GitHub item', () => {
  const { actions, issue, read } = setup()
  const openAct = () => {
    const data = read().taskPageData
    return typeof data === 'object' && data !== null && 'openGitHubOpenAct' in data
      ? data.openGitHubOpenAct
      : undefined
  }

  actions.openTaskPage?.({ openGitHubWorkItem: issue }, { recordTasksInteraction: false })
  const first = openAct()
  actions.openTaskPage?.({ openGitHubWorkItem: issue }, { recordTasksInteraction: false })

  expect(first).toBeDefined()
  expect(openAct()).not.toBe(first)
})

it('resumes the open item when Tasks is reopened from another view without a request', () => {
  const { actions, issue, read, leaveTasks } = setup()
  actions.openTaskPage?.({ openGitHubWorkItem: issue }, { recordTasksInteraction: false })
  const opened = read().taskPageData
  leaveTasks()
  actions.openTaskPage?.({}, { recordTasksInteraction: false })
  expect(read().taskPageData).toBe(opened)

  // A second click while Tasks is showing still goes to the list.
  actions.openTaskPage?.({}, { recordTasksInteraction: false })
  expect(read().taskPageData).toEqual({})
})
