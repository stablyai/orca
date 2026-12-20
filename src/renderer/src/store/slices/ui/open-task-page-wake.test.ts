// Opening Tasks is the user's entry: the opened source's first list read may wake its distro (E9).
import { expect, it, vi } from 'vitest'

vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({ isMainWindow: () => true }))

import { createUiTaskActions } from './ui-slice-task-actions'
import { takeTaskPageOpenWake } from '@/lib/work-items/task-page-open-wake'

it('arms the opened source for its first list read', () => {
  const state = {
    worktreeNavHistory: [],
    worktreeNavHistoryIndex: -1,
    recordViewVisit: () => {},
    activeView: 'terminal',
    settings: { defaultTaskSource: 'github' },
    taskResumeState: { githubMode: 'project' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: openTaskPage reads only the fields above.
  const actions = createUiTaskActions(() => {}, (() => state) as never)
  actions.openTaskPage?.({ taskSource: 'github' }, { recordTasksInteraction: false })
  expect(takeTaskPageOpenWake('github')).toBe(true)
})
