import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  canShowWorkspaceFileBrowserAction,
  getWorkspaceFilePreviewPlan,
  openFileInBrowserTab
} from './file-preview'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

function repo(id: string, overrides: Partial<Repo> = {}): Repo {
  return { id, path: '/src', displayName: id, badgeColor: '#000', addedAt: 0, ...overrides }
}

/** One worktree id published by this app and by an SSH host. */
function seedTwin(): void {
  useAppStore.setState({
    repos: [repo('R1'), repo('R2', { connectionId: 'c1', executionHostId: 'ssh:c1' })],
    worktreesByRepo: {
      R1: [makeWorktree({ id: 'twin', repoId: 'R1', path: '/src', hostId: 'local' })],
      R2: [makeWorktree({ id: 'twin', repoId: 'R2', path: '/src', hostId: 'ssh:c1' })]
    },
    activeWorktreeId: null
  })
}

/** One worktree id published by this app and by a paired server. */
function seedRuntimeTwin(): void {
  useAppStore.setState({
    repos: [repo('R1'), repo('R3', { executionHostId: 'runtime:env-1' })],
    worktreesByRepo: {
      R1: [makeWorktree({ id: 'twin', repoId: 'R1', path: '/src', hostId: 'local' })],
      R3: [
        makeWorktree({
          id: 'twin',
          repoId: 'R3',
          path: '/src',
          hostId: 'runtime:env-1',
          runtimeOwnerEnvironmentId: 'env-1'
        })
      ]
    },
    activeWorktreeId: null
  })
}

describe('getWorkspaceFilePreviewPlan for a twin worktree id', () => {
  it('refuses a twin no host settles', () => {
    seedTwin()
    const plan = getWorkspaceFilePreviewPlan(useAppStore.getState(), 'twin', '/src/index.html')
    expect(plan.status).toBe('unsupported')
    expect(
      canShowWorkspaceFileBrowserAction(useAppStore.getState(), 'twin', '/src/index.html')
    ).toBe(false)
  })

  it("plans the named host's copy", () => {
    seedTwin()
    const state = useAppStore.getState()
    expect(getWorkspaceFilePreviewPlan(state, 'twin', '/src/index.html', false, 'local')).toEqual({
      status: 'browser-tab',
      url: 'file:///src/index.html',
      title: 'index.html'
    })
    // The SSH copy has no Orca server to read the file from, so it never falls back to this machine's path.
    const ssh = getWorkspaceFilePreviewPlan(state, 'twin', '/src/index.html', false, 'ssh:c1')
    expect(ssh.status).toBe('unsupported')
    expect(ssh).not.toEqual(getWorkspaceFilePreviewPlan(state, 'twin', '/src/index.html'))
  })

  it("opens the named host's copy from a folder section", () => {
    seedTwin()
    const createBrowserTab = vi.fn()
    useAppStore.setState({ createBrowserTab })
    expect(
      canShowWorkspaceFileBrowserAction(useAppStore.getState(), 'twin', '/src/index.html', 'local')
    ).toBe(true)

    const plan = openFileInBrowserTab({
      filePath: '/src/index.html',
      worktreeId: 'twin',
      fileExecutionHostId: 'local',
      placementWorkspaceId: 'folder:f1'
    })

    expect(plan.status).toBe('browser-tab')
    expect(createBrowserTab).toHaveBeenCalledWith(
      'folder:f1',
      'file:///src/index.html',
      expect.objectContaining({ browserRuntimeEnvironmentId: null })
    )
  })

  it("keeps a paired server's copy refused, since its document grant cannot name the host", () => {
    seedRuntimeTwin()
    const state = useAppStore.getState()
    expect(
      getWorkspaceFilePreviewPlan(state, 'twin', '/src/index.html', false, 'runtime:env-1').status
    ).toBe('unsupported')
    expect(
      getWorkspaceFilePreviewPlan(state, 'twin', '/src/index.html', false, 'local').status
    ).toBe('browser-tab')
  })

  it("plans the named host's copy while that twin is the selected workspace", () => {
    seedTwin()
    useAppStore.setState({ activeWorktreeId: 'twin', activeWorkspaceExecutionHostId: 'local' })
    expect(
      getWorkspaceFilePreviewPlan(useAppStore.getState(), 'twin', '/src/index.html', false, 'local')
        .status
    ).toBe('browser-tab')
  })

  it("never opens a paired server's selected copy when the section names the local one", () => {
    seedRuntimeTwin()
    useAppStore.setState({
      activeWorktreeId: 'twin',
      activeWorkspaceExecutionHostId: 'runtime:env-1'
    })
    const plan = getWorkspaceFilePreviewPlan(
      useAppStore.getState(),
      'twin',
      '/src/index.html',
      false,
      'local'
    )
    expect(plan.status).not.toBe('doc-preview')
  })
})
