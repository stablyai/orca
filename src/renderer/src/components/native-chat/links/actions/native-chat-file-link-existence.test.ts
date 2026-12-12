import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { createNativeChatFileLinkExistence } from './native-chat-file-link-existence'

vi.mock('@/runtime/rpc/calls/host-route-call', () => ({
  callHostRoute: vi.fn()
}))

vi.mock('@/runtime/files/metadata/runtime-path-existence-batch', () => ({
  runtimePathsExist: vi.fn()
}))

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: vi.fn()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn(async () => true)
}))

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
  await new Promise((r) => setTimeout(r, 0))
}

const initialState = useAppStore.getState()
const originalWindow = globalThis.window

const remoteWorktreePath = '/home/dev/.local/share/orca/bots/helper'
const localWorktreePath = '/Users/dev/projects/orca'

function linkFor(text: string) {
  const [link] = extractTerminalFileLinks(text)
  expect(link?.pathText).toBe(text)
  return link!
}

describe('createNativeChatFileLinkExistence', () => {
  const pathsExistMock = vi.fn<(_paths: string[]) => Promise<boolean[]>>()
  const pathExistsMock = vi.fn<(_path: string) => Promise<boolean>>()

  beforeEach(() => {
    vi.clearAllMocks()
    pathsExistMock.mockResolvedValue([false])
    pathExistsMock.mockResolvedValue(false)
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        ...originalWindow,
        api: {
          ...originalWindow?.api,
          shell: {
            pathsExist: pathsExistMock,
            pathExists: pathExistsMock
          }
        }
      }
    })
    useAppStore.setState({
      ...initialState,
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-remote',
          name: 'Remote Bot',
          folderPath: remoteWorktreePath,
          executionHostId: 'runtime:env-remote'
        }),
        makeFolderWorkspace({
          id: 'fw-local',
          name: 'Local Repo',
          folderPath: localWorktreePath
        })
      ]
    })
  })

  afterEach(() => {
    useAppStore.setState(initialState)
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow
    })
  })

  it('asks the paired host for out-of-workspace ~/ paths with existenceOnly instead of statting the local machine', async () => {
    vi.mocked(callHostRoute).mockResolvedValueOnce({
      worktree: 'folder:fw-remote',
      relativePath: null,
      absolutePath: '/home/dev/reports/preview.html',
      exists: true,
      isDirectory: false
    })

    const existence = createNativeChatFileLinkExistence({
      cwd: remoteWorktreePath,
      worktreeId: 'folder:fw-remote',
      worktreePath: remoteWorktreePath,
      runtimeEnvironmentId: 'env-remote',
      connectionId: null
    })
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      const link = linkFor('~/reports/preview.html')
      expect(watcher.getSnapshot().check(link)).toBe(false)
      await flush()

      expect(watcher.getSnapshot().check(link)).toBe(true)
      expect(callHostRoute).toHaveBeenCalledWith(
        expect.anything(),
        'files.resolveTerminalPath',
        expect.objectContaining({
          pathText: '/home/dev/reports/preview.html',
          crossWorkspace: true,
          existenceOnly: true
        }),
        expect.anything()
      )
      expect(pathsExistMock).not.toHaveBeenCalled()
      expect(pathExistsMock).not.toHaveBeenCalled()
      expect(statRuntimePath).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('does not underline out-of-workspace directories on a paired host', async () => {
    vi.mocked(callHostRoute).mockResolvedValueOnce({
      worktree: 'folder:fw-remote',
      relativePath: null,
      absolutePath: '/home/dev/reports',
      exists: true,
      isDirectory: true
    })

    const existence = createNativeChatFileLinkExistence({
      cwd: remoteWorktreePath,
      worktreeId: 'folder:fw-remote',
      worktreePath: remoteWorktreePath,
      runtimeEnvironmentId: 'env-remote',
      connectionId: null
    })
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      const link = linkFor('/home/dev/reports/subdir')
      expect(watcher.getSnapshot().check(link)).toBe(false)
      await flush()

      expect(watcher.getSnapshot().check(link)).toBe(false)
      expect(callHostRoute).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it('keeps working when an older paired host strips existenceOnly and returns a grant', async () => {
    vi.mocked(callHostRoute).mockResolvedValueOnce({
      worktree: 'folder:fw-remote',
      relativePath: null,
      absolutePath: '/home/dev/reports/legacy.html',
      exists: true,
      isDirectory: false,
      openTarget: {
        kind: 'absolute-file',
        absolutePath: '/home/dev/reports/legacy.html',
        grantId: 'grant-1'
      }
    })

    const existence = createNativeChatFileLinkExistence({
      cwd: remoteWorktreePath,
      worktreeId: 'folder:fw-remote',
      worktreePath: remoteWorktreePath,
      runtimeEnvironmentId: 'env-remote',
      connectionId: null
    })
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      const link = linkFor('/home/dev/reports/legacy.html')
      expect(watcher.getSnapshot().check(link)).toBe(false)
      await flush()

      expect(watcher.getSnapshot().check(link)).toBe(true)
    } finally {
      unsubscribe()
    }
  })

  it('never falls back to client local stat when a paired-host out-of-workspace file is absent', async () => {
    vi.mocked(callHostRoute).mockResolvedValueOnce({
      worktree: 'folder:fw-remote',
      relativePath: null,
      exists: false,
      isDirectory: false
    })

    const existence = createNativeChatFileLinkExistence({
      cwd: remoteWorktreePath,
      worktreeId: 'folder:fw-remote',
      worktreePath: remoteWorktreePath,
      runtimeEnvironmentId: 'env-remote',
      connectionId: null
    })
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      const link = linkFor('/home/dev/reports/missing.html')
      expect(watcher.getSnapshot().check(link)).toBe(false)
      await flush()

      expect(watcher.getSnapshot().check(link)).toBe(false)
      expect(callHostRoute).toHaveBeenCalledTimes(1)
      expect(pathsExistMock).not.toHaveBeenCalled()
      expect(statRuntimePath).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('keeps paired-host inside-workspace checks on runtimePathsExist', async () => {
    vi.mocked(runtimePathsExist).mockResolvedValueOnce([{ exists: true }])

    const existence = createNativeChatFileLinkExistence({
      cwd: remoteWorktreePath,
      worktreeId: 'folder:fw-remote',
      worktreePath: remoteWorktreePath,
      runtimeEnvironmentId: 'env-remote',
      connectionId: null
    })
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      const link = linkFor('notes/report.md')
      expect(watcher.getSnapshot().check(link)).toBe(false)
      await flush()

      expect(watcher.getSnapshot().check(link)).toBe(true)
      expect(runtimePathsExist).toHaveBeenCalledTimes(1)
      expect(callHostRoute).not.toHaveBeenCalled()
      expect(pathsExistMock).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('keeps local workspace checks on local shell.pathsExist', async () => {
    pathsExistMock.mockResolvedValueOnce([true])

    const existence = createNativeChatFileLinkExistence({
      cwd: localWorktreePath,
      worktreeId: 'folder:fw-local',
      worktreePath: localWorktreePath,
      runtimeEnvironmentId: null,
      connectionId: null
    })
    const watcher = existence.watch()
    const unsubscribe = watcher.subscribe(() => {})
    try {
      const link = linkFor('/Users/dev/Downloads/report.html')
      expect(watcher.getSnapshot().check(link)).toBe(false)
      await flush()

      expect(watcher.getSnapshot().check(link)).toBe(true)
      expect(pathsExistMock).toHaveBeenCalledWith(['/Users/dev/Downloads/report.html'])
      expect(callHostRoute).not.toHaveBeenCalled()
      expect(runtimePathsExist).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })
})
