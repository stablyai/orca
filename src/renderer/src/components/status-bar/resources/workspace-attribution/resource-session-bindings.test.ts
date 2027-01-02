import { expect, it } from 'vitest'
import type { PtyListedSession } from '#shared/terminal/pty/lifecycle/pty-listed-session'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { NO_ACTIVITY_STAMPS } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { buildResourcePtyRows } from '../pty/resource-pty-view-model'
import {
  countUnboundDaemonSessions,
  selectUnboundDaemonSessions
} from './resource-session-bindings'

const listed = (
  id: string,
  agentOwnership: PtyListedSession['agentOwnership'],
  heldByOtherWindow?: true
): PtyListedSession => ({
  id,
  cwd: '/',
  title: '',
  agentOwnership,
  ...(heldByOtherWindow ? { heldByOtherWindow } : {})
})

it('counts only sessions this window could end as orphans', () => {
  const sessions = [
    listed('other-window', 'absent', true),
    listed('orphan', 'absent'),
    listed('bound', 'absent'),
    listed('deferred', 'absent'),
    listed('agent', 'present'),
    listed('unproven', 'unknown')
  ]
  const tabs = [
    makeTab({ id: 'tab', worktreeId: 'wt', ptyId: 'bound' }),
    makeTab({ id: 'ssh', worktreeId: 'wt' })
  ]
  const inputs = {
    tabsByWorktree: { wt: tabs },
    ptyIdsByTabId: {},
    deferredSshSessionIdsByTabId: { ssh: 'deferred' },
    workspaceSessionReady: true
  }

  expect(
    selectUnboundDaemonSessions(sessions, { ...inputs, workspaceSessionReady: false })
  ).toEqual([])
  expect(selectUnboundDaemonSessions(sessions, inputs).map((session) => session.id)).toEqual([
    'orphan'
  ])
  expect(countUnboundDaemonSessions(sessions, inputs)).toBe(1)
})

it('keeps a local terminal bound when a paired server holds the same workspace id', () => {
  const rows = buildResourcePtyRows({
    sessions: [listed('local-pty', 'absent')],
    bindings: {
      tabsByWorktree: { wt: [makeTab({ id: 'tab', worktreeId: 'wt', ptyId: 'local-pty' })] },
      ptyIdsByTabId: {},
      workspaceSessionReady: true
    },
    worktrees: [
      makeWorktree({ id: 'wt', repoId: 'repo', hostId: 'local' }),
      makeWorktree({ id: 'wt', repoId: 'repo', hostId: 'runtime:server' })
    ],
    repos: [],
    projectGroups: [],
    activityStamps: {
      worktreeActivityStamps: NO_ACTIVITY_STAMPS,
      folderActivityStamps: NO_ACTIVITY_STAMPS
    }
  })

  expect(rows.map((row) => [row.binding, row.tabId])).toEqual([['bound', 'tab']])
})
