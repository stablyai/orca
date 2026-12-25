import { expect, it } from 'vitest'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import {
  countUnboundDaemonSessions,
  selectUnboundDaemonSessions
} from './resource-session-bindings'
import { mergeSnapshotAndSessions } from './merge-snapshot-and-sessions'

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

it('keeps the current split pane for a bound session with no memory sample', () => {
  const left = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b'
  const right = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d'
  const groups = mergeSnapshotAndSessions(
    null,
    [listed('pty-left', 'absent'), listed('pty-right', 'absent')],
    {
      tabsByWorktree: { 'repo::/w1': [makeTab({ id: 'tab-1', worktreeId: 'repo::/w1' })] },
      ptyIdsByTabId: { 'tab-1': ['pty-left', 'pty-right'] },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', leafId: left },
            second: { type: 'leaf', leafId: right }
          },
          activeLeafId: left,
          expandedLeafId: null,
          ptyIdsByLeafId: { [left]: 'pty-left', [right]: 'pty-right' }
        }
      },
      workspaceSessionReady: true,
      repoDisplayNameById: new Map(),
      repoConnectionIdById: new Map(),
      repoRuntimeHostIdById: new Map()
    }
  )
  const session = groups
    .flatMap((group) => group.worktrees)
    .flatMap((row) => row.sessions)
    .find((row) => row.sessionId === 'pty-right')

  expect(session).toMatchObject({ tabId: 'tab-1', paneKey: `tab-1:${right}` })
})
