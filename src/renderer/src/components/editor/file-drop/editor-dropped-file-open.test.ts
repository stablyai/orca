import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { captureEditorFileDropOpen } from './editor-dropped-file-open'

const { statOnHost, uploadToHost } = vi.hoisted(() => ({
  statOnHost: vi.fn(),
  uploadToHost: vi.fn()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: statOnHost
}))
vi.mock('@/runtime/files/imports/runtime-file-import-client', async (original) => ({
  ...(await original<object>()),
  importExternalPathsToRuntime: uploadToHost
}))

const PROJECT = '/home/me/app'
const WORKTREE = `r::${PROJECT}`
const IN_PROJECT = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app\\a.ts'
const ON_WINDOWS = 'C:\\Users\\me\\shot.png'

const repo = (executionHostId: ExecutionHostId, connectionId: string | null): Repo => ({
  id: 'r',
  path: PROJECT,
  displayName: 'app',
  badgeColor: '',
  addedAt: 0,
  executionHostId,
  connectionId
})
const worktree = (hostId: ExecutionHostId, runtimeOwnerEnvironmentId: string) =>
  makeWorktree({ id: WORKTREE, repoId: 'r', path: PROJECT, hostId, runtimeOwnerEnvironmentId })

function moveProjectToOtherServer(): void {
  useAppStore.setState({
    repos: [repo('runtime:other', null)],
    worktreesByRepo: { r: [worktree('runtime:other', 'other')] }
  })
}

const drop = () => captureEditorFileDropOpen({ worktreeId: WORKTREE })([IN_PROJECT, ON_WINDOWS])
const uploaded = () => uploadToHost.mock.calls.map(([, paths]) => paths)
const opened = () => useAppStore.getState().openFiles.map((file) => file.filePath)

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' })
  statOnHost.mockResolvedValue({ size: 1, isDirectory: false, mtime: 1 })
  uploadToHost.mockResolvedValue({ results: [] })
  useAppStore.setState({
    runtimeEnvironmentCatalogHydrated: true,
    runtimeEnvironments: [
      {
        ...runtimeEnvironment('wsl', 'r1', 1),
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
      },
      runtimeEnvironment('other', 'r2', 1)
    ],
    repos: [repo('runtime:wsl', null)],
    worktreesByRepo: { r: [worktree('runtime:wsl', 'wsl')] }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('opens a dropped project file of a WSL host in place and uploads the rest', async () => {
  await drop()
  expect(opened()).toEqual(['/home/me/app/a.ts'])
  expect(uploaded()).toEqual([[ON_WINDOWS]])
})

function connected(targetId: string): SshConnectionState {
  return {
    targetId,
    status: 'connected',
    error: null,
    reconnectAttempt: 0,
    connectionGeneration: 1
  }
}

it('never takes a WSL file for one of an SSH project behind that host', async () => {
  // The same project on a second host leaves the workspace's connection id unresolved.
  useAppStore.setState({
    repos: [repo('runtime:wsl', 'box'), repo('runtime:other', null)],
    worktreesByRepo: { r: [worktree('ssh:box', 'wsl'), worktree('runtime:other', 'other')] },
    activeWorktreeId: WORKTREE,
    activeWorkspaceExecutionHostId: 'runtime:wsl'
  })
  useAppStore.getState().setEnvironmentSshConnectionState('wsl', 'box', connected('box'))
  await drop()
  expect(opened()).toEqual([])
  expect(uploaded()).toEqual([[IN_PROJECT, ON_WINDOWS]])
})

it('uploads nothing once the workspace changes host during the drop', async () => {
  statOnHost.mockImplementation(async () => {
    moveProjectToOtherServer()
    return { size: 1, isDirectory: false, mtime: 1 }
  })
  await drop()
  expect(opened()).toEqual([])
  expect(uploaded()).toEqual([])
})

function selectFolderCopy(first: ExecutionHostId, second: ExecutionHostId): void {
  useAppStore.setState({
    repos: [],
    worktreesByRepo: {},
    projectGroups: [
      {
        id: 'g',
        name: 'Folders',
        parentPath: '/srv',
        executionHostId: first,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0
      }
    ],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'fw',
        projectGroupId: 'g',
        folderPath: '/srv/first',
        executionHostId: first
      }),
      makeFolderWorkspace({
        id: 'fw',
        projectGroupId: 'g',
        folderPath: '/srv/second',
        executionHostId: second
      })
    ],
    activeWorktreeId: 'folder:fw',
    activeWorkspaceExecutionHostId: second
  })
  uploadToHost.mockResolvedValue({
    results: [{ status: 'imported', kind: 'file', destPath: '/srv/second/.orca/drops/shot.png' }]
  })
}

it('uploads an OS drop into the selected host copy of a folder workspace', async () => {
  selectFolderCopy('runtime:wsl', 'runtime:other')
  await captureEditorFileDropOpen({ worktreeId: 'folder:fw' })([ON_WINDOWS])

  expect(uploadToHost.mock.calls[0]?.[2]).toBe('/srv/second/.orca/drops')
  expect(opened()).toEqual(['/srv/second/.orca/drops/shot.png'])
})

it('uploads a Windows file to the selected direct SSH copy of a shared folder', async () => {
  selectFolderCopy('ssh:a', 'ssh:b')
  useAppStore.getState().setSshConnectionState('b', connected('b'))
  // Direct SSH opens the tab through the local layout owner.
  statOnHost.mockResolvedValue({ ok: true, result: {} })

  await captureEditorFileDropOpen({ worktreeId: 'folder:fw' })([ON_WINDOWS])

  expect(uploadToHost.mock.calls[0]?.[0]).toMatchObject({
    connectionId: 'b',
    expectedSshTargetId: 'b',
    expectedSshConnectionGeneration: 1
  })
  expect(uploadToHost.mock.calls[0]?.[2]).toBe('/srv/second/.orca/drops')
  expect(opened()).toEqual(['/srv/second/.orca/drops/shot.png'])
})
