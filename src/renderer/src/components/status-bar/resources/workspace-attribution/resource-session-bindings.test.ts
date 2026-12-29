import { expect, it } from 'vitest'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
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
