import { expect, it } from 'vitest'
import { isAutomationRunWorkspace } from './automation-run-workspace-match'

it('matches a run recorded under a re-keyed C:\\ worktree id through the row prior ids', () => {
  const row = {
    id: 'repo-1::C:/Users/dev/task',
    priorWorktreeIds: ['repo-1::C:\\Users\\dev\\task']
  }
  expect(isAutomationRunWorkspace(row, 'repo-1::C:\\Users\\dev\\task')).toBe(true)
  expect(isAutomationRunWorkspace(row, 'repo-1::C:/Users/dev/task')).toBe(true)
  expect(isAutomationRunWorkspace(row, 'repo-1::D:/Users/dev/task')).toBe(false)
  expect(isAutomationRunWorkspace(row, null)).toBe(false)
})
