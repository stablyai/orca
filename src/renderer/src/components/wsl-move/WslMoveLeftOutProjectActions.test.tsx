// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RemoveFolderDialog from '@/components/sidebar/workspace-actions/deletion/RemoveFolderDialog'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import { WslMoveLeftOutProjectActions } from './WslMoveLeftOutProjectActions'

const initial = useAppStore.getInitialState()
const repo: Repo = {
  id: 'app',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 1
}
const onHost: Repo = {
  ...repo,
  id: 'host-app',
  path: '/home/dev/app',
  executionHostId: 'runtime:wsl:ubuntu'
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the lookup and the delete read.
const notes = {
  id: 'notes',
  name: 'notes',
  folderPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
  projectGroupId: 'g1'
} as FolderWorkspace
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields that say who owns the folder.
const group = { id: 'g1', name: 'g1', createdFrom: 'manual' } as ProjectGroup

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh', () => ({
  refreshRuntimeSidebar: async () => {}
}))
const connect = vi.fn()
const stoppedUbuntu: AppState['wslHostStatuses'] = {
  'wsl:ubuntu': {
    environmentId: 'wsl:ubuntu',
    distro: 'Ubuntu',
    state: 'distro-stopped',
    detail: null
  }
}
const addRepoPath = vi.fn()
const openModal = vi.fn()
const deleteFolder = vi.fn()

beforeEach(() => {
  deleteFolder.mockResolvedValue(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the folder delete and the start are called.
  window.api = {
    folderWorkspaces: { delete: deleteFolder },
    runtimeEnvironments: { connect }
  } as unknown as typeof window.api
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/dev'), experimentalWslHosts: true },
    repos: [repo],
    folderWorkspaces: [notes],
    projectGroups: [group],
    addRepoPath,
    openModal,
    runtimeEnvironments: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields that make it Ubuntu's host.
      {
        id: 'wsl:ubuntu',
        name: 'Ubuntu',
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
      } as never
    ]
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAppStore.setState(initial, true)
})

const show = (kind: 'repo' | 'folder', id: string, conflict = false) =>
  render(
    <WslMoveLeftOutProjectActions
      project={{ kind, id, hostPath: `/home/dev/${id}`, onHost: conflict }}
      name={id}
      distro="ubuntu"
    />
  )
const click = async (name: string): Promise<void> => {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name })))
}

describe('a project a move leaves on this computer', () => {
  it('is added on the host only after the confirm, and offers Remove only once it is there', async () => {
    addRepoPath.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      useAppStore.setState({ repos: [repo, onHost] })
      return onHost
    })
    show('repo', 'app')
    await click('Add on host')
    expect(addRepoPath).not.toHaveBeenCalled()
    await click('Add on host')
    await waitFor(() =>
      expect(addRepoPath).toHaveBeenCalledWith('/home/dev/app', 'git', {
        runtimeEnvironmentId: 'wsl:ubuntu',
        displayName: 'app'
      })
    )
    expect(screen.queryByRole('button', { name: 'Remove from this computer' })).toBeNull()
    await click('Add on host')
    await click('Add on host')
    expect(screen.queryByRole('button', { name: 'Add on host' })).toBeNull()
    expect(openModal).not.toHaveBeenCalled()
    await click('Remove from this computer')
    expect(openModal).toHaveBeenCalledWith('confirm-remove-folder', {
      repoId: 'app',
      displayName: 'app',
      hostId: 'local',
      alsoOnWslHost: 'ubuntu'
    })
  })

  it('asks again when the host gets the project while its Add waits for the confirm', async () => {
    show('repo', 'app')
    await click('Add on host')
    const listed: Repo = { ...onHost, executionHostId: 'runtime:wsl%3Aubuntu' }
    act(() => useAppStore.setState({ repos: [repo, listed] }))
    await click('Remove from this computer')
    expect(deleteFolder).not.toHaveBeenCalled()
    expect(openModal).toHaveBeenCalledWith(
      'confirm-remove-folder',
      expect.objectContaining({ repoId: 'app' })
    )
  })

  it('starts a distro stopped outside Orca before the add, only once confirmed', async () => {
    const calls: string[] = []
    connect.mockImplementation(async () => {
      calls.push('start')
      return { ok: true, result: {} }
    })
    addRepoPath.mockImplementation(async () => {
      calls.push('add')
      return onHost
    })
    useAppStore.setState({ wslHostStatuses: stoppedUbuntu })
    show('repo', 'app')
    await click('Add on host')
    expect(calls).toEqual([])
    await click('Add on host')
    await waitFor(() => expect(calls).toEqual(['start', 'add']))
  })

  it('adds nothing and says why when the distro will not start', async () => {
    connect.mockRejectedValue(new Error('boot failed'))
    useAppStore.setState({ wslHostStatuses: stoppedUbuntu })
    show('repo', 'app')
    await click('Add on host')
    await click('Add on host')
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Ubuntu')))
    expect(addRepoPath).not.toHaveBeenCalled()
    expect(useAppStore.getState().repos).toEqual([repo])
    expect(screen.getByRole('button', { name: 'Add on host' })).toBeTruthy()
  })

  it('offers only Remove when the host already had its folder', () => {
    show('repo', 'app', true)
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Remove from this computer'
    ])
  })

  it('removes a folder workspace without running its Archive script', async () => {
    // The store loads it on first use, which can outlast waitFor.
    await import('@/store/folder-workspaces/folder-workspace-mutations')
    show('folder', 'notes', true)
    await click('Remove from this computer')
    expect(deleteFolder).not.toHaveBeenCalled()
    await click('Remove from this computer')
    await waitFor(() =>
      expect(deleteFolder).toHaveBeenCalledWith({ folderWorkspaceId: 'notes', runHooks: false })
    )
  })

  it('removes only the copy on this computer, and only once the dialog is confirmed', async () => {
    const removeProject = vi.fn<AppState['removeProject']>().mockResolvedValue(undefined)
    useAppStore.setState({ repos: [repo, onHost], openModal: initial.openModal, removeProject })
    show('repo', 'app', true)
    render(<RemoveFolderDialog />)
    await click('Remove from this computer')
    expect(removeProject).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Remove' }).hasAttribute('disabled')).toBe(true)
    await click('Remove')
    expect(removeProject).not.toHaveBeenCalled()
    await act(
      async () =>
        void fireEvent.change(screen.getByPlaceholderText('app'), { target: { value: 'app' } })
    )
    expect(screen.getByRole('button', { name: 'Remove' }).hasAttribute('disabled')).toBe(false)
    await click('Remove')
    expect(removeProject).toHaveBeenCalledExactlyOnceWith(
      'app',
      expect.objectContaining({ hostId: 'local' })
    )
  })

  it('counts the open chats its removal closes', async () => {
    const workspaceId = `app::${repo.path}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the dialog counts by.
    const rows = {
      worktreesByRepo: { app: [{ id: workspaceId, repoId: 'app', isMainWorktree: true }] },
      unifiedTabsByWorktree: {
        [workspaceId]: ['agent-session', 'terminal', 'agent-session'].map((contentType, index) => ({
          id: `tab-${index}`,
          contentType
        }))
      }
    } as unknown as Partial<AppState>
    useAppStore.setState({ ...rows, openModal: initial.openModal })
    show('repo', 'app', true)
    render(<RemoveFolderDialog />)
    await click('Remove from this computer')
    expect(screen.getByRole('dialog').textContent?.match(/\d+/g)).toEqual(['2'])
  })
})
