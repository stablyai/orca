import { describe, expect, it } from 'vitest'
import type { AppState } from '../../../store/types'
import { undoTerminalPrewarmNarrowing } from '../worktree-prewarm/terminal-worktree-prewarm'
import { mountVisibleGridViewMembers } from './grid-view-member-mounts'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

const LIVE_TAB = { id: 'live', ptyId: 'pty-live', restoredFromSession: false }
// Restored from the last session with nothing bound yet: it must wait until it is shown.
const SAVED_TAB = { id: 'saved', ptyId: null, restoredFromSession: true }

describe('mountVisibleGridViewMembers', () => {
  it("keeps a member's unbound saved tabs waiting after a prewarm lease is released", () => {
    // A hover prewarm mounted member B with only its live tab before B joined the grid view.
    const prewarmAllowed = new Set([LIVE_TAB.id])
    const restrictions = new Map<string, ReadonlySet<string>>([['b', prewarmAllowed]])
    const controller = {
      visibleWorkspaceIds: ['a', 'b'],
      renderedActiveWorktreeId: 'a',
      tabsByWorktree: { b: [LIVE_TAB, SAVED_TAB] },
      backgroundMountTabIdsByWorktreeRef: { current: restrictions },
      mountedWorktreeIdsRef: { current: new Set(['b']) },
      activationDeferredMountTabIdsByWorktreeRef: { current: new Map() }
    } as unknown as TerminalParkingFoundation
    const storeState = {
      ptyIdsByTabId: {},
      terminalLayoutsByTabId: {},
      pendingStartupByTabId: {}
    } as unknown as AppState

    mountVisibleGridViewMembers(controller, storeState, () => new Set([LIVE_TAB.id]))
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
