// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { createProjectMovePauseFollower } from '@/components/sidebar/workspace-actions/sleep/project-move-pause-follower'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { installSetWindowSelectionSync } from '@/app-shell/window-ownership/set-window-selection-sync'
import { installWindowOwnershipSelectionSync } from '@/app-shell/window-ownership/window-ownership-selection-sync'

const SIBLING_WORKTREE_KEY = 'repo-sibling::/projects/sibling'
const unsubs: (() => void)[] = []

afterEach(() => {
  unsubs.splice(0).forEach((stop) => stop())
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it.each([
  { kind: 'workspace', when: 'now' },
  { kind: 'tab', when: 'user-input' }
] as const)(
  'leaves what a project move paused unselected in a $kind window until it resumes ($when)',
  async ({ kind, when }) => {
    const winKey = 'win-second'
    const appWindow = Object.assign(new EventTarget(), {
      api: { ownership: { windowKey: winKey, windowKind: kind } }
    })
    vi.stubGlobal('window', appWindow)
    const place = { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: SIBLING_WORKTREE_KEY } as const
    const claim: WindowClaim =
      kind === 'tab'
        ? { ...place, kind: 'group', groupId: 'grp-tab' }
        : { ...place, kind: 'workspace' }
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: SIBLING_WORKTREE_KEY,
      activeWorkspaceKey: worktreeWorkspaceKey(SIBLING_WORKTREE_KEY),
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      worktreesByRepo: {
        'repo-sibling': [
          makeWorktree({ id: SIBLING_WORKTREE_KEY, repoId: 'repo-sibling', hostId: 'local' })
        ]
      }
    })
    setWindowOwnershipSnapshot(
      {
        claims: [{ windowKey: winKey, claims: [claim] }],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, SIBLING_WORKTREE_KEY)]: winKey
        }
      },
      { hydrated: true }
    )
    installWindowOwnershipSelectionSync(unsubs)
    installSetWindowSelectionSync(unsubs)
    const pause = createProjectMovePauseFollower(() => {})

    await pause.request({
      requestId: 'move-1',
      protocol: 1,
      phase: 'prepare',
      worktreeIds: [SIBLING_WORKTREE_KEY]
    })
    useAppStore.getState().setActiveWorktree(null)
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    await pause.request({ phase: 'resume', worktreeIds: [SIBLING_WORKTREE_KEY], when })
    if (when === 'user-input') {
      expect(useAppStore.getState().activeWorktreeId).toBeNull()
      appWindow.dispatchEvent(new Event('focus'))
      expect(useAppStore.getState().activeWorktreeId).toBeNull()
      appWindow.dispatchEvent(new Event('pointerdown'))
    }
    expect(useAppStore.getState().activeWorktreeId).toBe(SIBLING_WORKTREE_KEY)
  }
)
