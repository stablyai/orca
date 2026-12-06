import { describe, expect, it, vi } from 'vitest'
import {
  PTY_A,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

// A pin is a promise the user made to that terminal: every in-process close and stop route that
// targets a workspace must leave a pinned tab's PTY running, exactly as the close paths already do.
describe('an in-process stop of a pinned terminal', () => {
  it('leaves a pinned tab’s PTY running and reports nothing stopped', async () => {
    const { runtime, stopped } = await setupMainOwnedWorkspace({ pinned: true })

    const result = await runtime.stopTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      list: 'host',
      resolvedWorktreeId: WORKTREE_ID
    })

    expect(stopped).not.toContain(PTY_A)
    expect(result.stopped).toBe(0)
  })

  it('still stops the terminal once the user unpins the tab', async () => {
    const { runtime, stopped } = await setupMainOwnedWorkspace({ pinned: false })

    await runtime.stopTerminalsForWorktree(`id:${WORKTREE_ID}`, {
      list: 'host',
      resolvedWorktreeId: WORKTREE_ID
    })

    expect(stopped).toContain(PTY_A)
  })
})
