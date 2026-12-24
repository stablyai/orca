import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import {
  applyWslMoveSessionFocus,
  registerWslMoveMainRewriteStores
} from './wsl-move-main-rewrite-stores'
import {
  listWslMoveDesktopRewriteStores,
  resetWslMoveDesktopRewriteStoresForTests
} from './wsl-move-desktop-rewrite-stores'
import { wslMoveDesktopRewriteContext } from './wsl-move-desktop-rewrite'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import type { WslMoveRewriteScope } from './wsl-move-rewrite-scope'
import { wslMoveSessionGlobalsPatch } from '../terminal-state/wsl-move-session-rewrite'

const UNC = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p'
const HOST = 'repo-1::/home/u/p'
const scope: WslMoveRewriteScope = {
  inScope: (owner) => getRepoIdFromWorktreeId(owner.replace(/^worktree:/, '')) === 'repo-1',
  repoInScope: (repoId) => repoId === 'repo-1',
  worktreeId: (id) => (id === UNC ? HOST : id),
  path: (value) => value,
  destinationHostId: 'runtime:env-1'
}

/** What the move's pause leaves on disk: it slept the active workspace, which cleared the focus. */
function profileAfterPause(focus: Partial<WorkspaceSessionState> = {}) {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    activeRepoId: 'repo-1',
    activeTabId: 'tab-claude',
    activeWorktreeId: null,
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: null,
    ...focus
  }
  return {
    getWorkspaceSession: () => session,
    patchWorkspaceSession: vi.fn()
  }
}

const focusBeforePause = {
  activeWorktreeId: UNC,
  activeWorkspaceKey: null,
  activeWorkspaceExecutionHostId: 'local' as const
}

describe("a committed move's focus rewrite", () => {
  it("moves the focus the pause cleared onto the host's copy", () => {
    const profile = profileAfterPause()
    expect(
      applyWslMoveSessionFocus(profile, scope, wslMoveSessionGlobalsPatch, focusBeforePause)
    ).toBe(true)
    expect(profile.patchWorkspaceSession).toHaveBeenCalledWith(
      { activeWorkspaceExecutionHostId: 'runtime:env-1', activeWorktreeId: HOST },
      'local'
    )
  })

  it('keeps a workspace the user chose after the pause', () => {
    const profile = profileAfterPause({ activeWorktreeId: 'repo-2::C:\\src\\other' })
    expect(
      applyWslMoveSessionFocus(profile, scope, wslMoveSessionGlobalsPatch, focusBeforePause)
    ).toBe(false)
    expect(profile.patchWorkspaceSession).not.toHaveBeenCalled()
  })

  it('leaves the focus alone when the move did not take the focused workspace', () => {
    const profile = profileAfterPause()
    expect(
      applyWslMoveSessionFocus(profile, scope, wslMoveSessionGlobalsPatch, {
        ...focusBeforePause,
        activeWorktreeId: 'repo-2::C:\\src\\other'
      })
    ).toBe(false)
  })
})

describe("the committed move's session-globals store", () => {
  afterEach(() => resetWslMoveDesktopRewriteStoresForTests())

  it('moves the focus journaled before the pause onto the host', async () => {
    const unc = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1'
    const profile = {
      ...profileAfterPause(),
      getUI: vi.fn(),
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getProjects: () => [],
      getRepos: () => [],
      updateUI: vi.fn(),
      setWorkspaceSession: vi.fn(),
      flushPendingOrThrowAsync: async () => {}
    }
    registerWslMoveMainRewriteStores(profile)
    const store = listWslMoveDesktopRewriteStores().find((entry) => entry.id === 'session-globals')
    const cutover = wslMoveCutoverFixture('move-1', 'destination-committed', {
      focusBeforePause: {
        activeWorktreeId: unc,
        activeWorkspaceKey: null,
        activeWorkspaceExecutionHostId: 'local'
      }
    })
    if (store?.side !== 'main') {
      throw new Error('session-globals is a main-side store')
    }
    await store.run(wslMoveDesktopRewriteContext('/unused', cutover))
    expect(profile.patchWorkspaceSession).toHaveBeenCalledWith(
      {
        activeWorkspaceExecutionHostId: toRuntimeExecutionHostId(cutover.destinationEnvironmentId),
        activeWorktreeId: 'repo-1::/home/dev/repo-1'
      },
      'local'
    )
  })
})
