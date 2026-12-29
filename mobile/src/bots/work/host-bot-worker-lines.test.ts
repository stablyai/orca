// A finished worker folds on this answer, so a wrong "quiet" hides an agent that still works or failed.
import { expect, it } from 'vitest'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { isQuietWorkerRow } from './host-bot-worker-lines'

const row = (sidebarStatus: string, agentState: 'working' | 'done') =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the rule reads.
  ({ sidebarStatus, status: 'active', agents: [{ state: agentState }] }) as unknown as Worktree

it('lets a finished worker fold while its tab is only open, not one whose agent went quiet at work', () => {
  expect(isQuietWorkerRow(row('active', 'done'))).toBe(true)
  expect(isQuietWorkerRow(row('active', 'working'))).toBe(false)
  expect(isQuietWorkerRow(row('failed', 'done'))).toBe(false)
})
