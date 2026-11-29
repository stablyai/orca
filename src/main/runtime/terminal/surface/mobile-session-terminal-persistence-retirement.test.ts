import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import {
  fleet,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import {
  isTerminalSurfaceUnrecorded,
  sanitizeWorkspaceSessionTerminalRetirements
} from './mobile-session-terminal-persistence-retirement'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

describe('exit retirement after a main-owned pane close', () => {
  it('has nothing left to record, and the close alone still fences a stale window save', () => {
    const before = fleet()
    before.terminalLayoutsByTabId.t22!.ptyIdsByLeafId = {
      [leaf(22)]: 'pty-a',
      [leaf(122)]: 'pty-b'
    }
    const surface = { worktreeId: key(22), parentTabId: 't22', leafId: leaf(122), ptyId: 'pty-b' }
    expect(isTerminalSurfaceUnrecorded(before, surface)).toBe(false)

    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      before,
      { type: 'closePane', workspace: key(22), tabId: 't22', leafId: leaf(122) },
      {}
    )
    const after = closed.session!
    expect(isTerminalSurfaceUnrecorded(after, surface)).toBe(true)

    // A window save captured before the close still lists the pane.
    const stale = sanitizeWorkspaceSessionTerminalRetirements(before, after)
    const leaves = collectLayoutLeafIdsInOrder(stale.terminalLayoutsByTabId.t22!.root)
    expect(leaves).toEqual([leaf(22)])
  })
})
