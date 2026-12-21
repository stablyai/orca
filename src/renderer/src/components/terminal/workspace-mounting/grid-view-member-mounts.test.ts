import { describe, expect, it } from 'vitest'
import { makeTab } from '../../../store/terminals/testing/terminal-tab.test-fixture'
import { undoTerminalPrewarmNarrowing } from '../worktree-prewarm/terminal-worktree-prewarm'
import { mountVisibleGridViewMembers } from './grid-view-member-mounts'
import { MountedTerminalWorktrees } from './split-group-mount'

const LIVE_TAB = makeTab({ id: 'live', worktreeId: 'b', ptyId: 'pty-live' })
// Restored from the last session with nothing bound yet: it must wait until it is shown.
const SAVED_TAB = makeTab({ id: 'saved', worktreeId: 'b', restoredFromSession: true })

describe('mountVisibleGridViewMembers', () => {
  it("keeps a member's unbound saved tabs waiting after a prewarm lease is released", () => {
    // A hover prewarm mounted member B with only its live tab before B joined the grid view.
    const prewarmAllowed = new Set([LIVE_TAB.id])
    const restrictions = new Map<string, ReadonlySet<string>>([['b', prewarmAllowed]])
    const mounted = new MountedTerminalWorktrees()
    mounted.add('b')

    mountVisibleGridViewMembers(
      {
        visibleWorkspaceIds: ['a', 'b'],
        renderedActiveWorktreeId: 'a',
        tabsByWorktree: { b: [LIVE_TAB, SAVED_TAB] },
        backgroundMountTabIdsByWorktreeRef: { current: restrictions },
        mountedWorktreeIdsRef: { current: mounted },
        activationDeferredMountTabIdsByWorktreeRef: { current: new Map() },
        probeHoldsByWorktreeRef: { current: new Map() }
      },
      {
        ptyIdsByTabId: {},
        terminalLayoutsByTabId: {},
        pendingStartupByTabId: {},
        terminalPaneStartsByPaneKey: {}
      },
      () => new Set([LIVE_TAB.id])
    )
    undoTerminalPrewarmNarrowing({
      restrictions,
      deferredMountTabIdsByWorktree: new Map(),
      worktreeId: 'b',
      narrowing: { allowedTabIds: prewarmAllowed, deferredTabIds: new Set() },
      isActivated: false
    })

    expect(restrictions.get('b')).toEqual(new Set([LIVE_TAB.id]))
  })
})
