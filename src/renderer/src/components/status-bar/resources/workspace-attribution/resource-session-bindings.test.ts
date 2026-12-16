import { expect, it } from 'vitest'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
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
    listed('agent', 'present'),
    listed('unproven', 'unknown')
  ]
  const inputs = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: binding reads only id and ptyId.
    tabsByWorktree: { wt: [{ id: 'tab', ptyId: 'bound' } as TerminalTab] },
    ptyIdsByTabId: {},
    workspaceSessionReady: true
  }

  expect(selectUnboundDaemonSessions(sessions, inputs).map((session) => session.id)).toEqual([
    'orphan'
  ])
  expect(countUnboundDaemonSessions(sessions, inputs)).toBe(1)
})
