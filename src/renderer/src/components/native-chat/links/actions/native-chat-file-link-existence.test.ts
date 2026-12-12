import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { runtimeEnvironmentSupportsCapabilities } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import type * as RuntimePathExistenceBatchModule from '@/runtime/files/metadata/runtime-path-existence-batch'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { createNativeChatFileLinkExistence } from './native-chat-file-link-existence'

vi.mock('@/runtime/rpc/calls/host-route-call', () => ({
  callHostRoute: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

vi.mock('@/runtime/files/metadata/runtime-path-existence-batch', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimePathExistenceBatchModule>()
  return {
    ...actual,
    runtimePathsExist: vi.fn()
  }
})

vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: vi.fn()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn(async () => true),
  runtimeEnvironmentSupportsCapabilities: vi.fn(async () => [true])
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
    replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1, pairingRevision: 1 }])
    vi.mocked(runtimeEnvironmentSupportsCapabilities).mockResolvedValue([true])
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

  it('asks the paired host via files.hostPathsExist for out-of-workspace ~/ paths instead of statting the local machine', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce([{ exists: true }])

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
      expect(callRuntimeRpc).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'environment', environmentId: 'env-remote' }),
        'files.hostPathsExist',
        expect.objectContaining({
          paths: ['/home/dev/reports/preview.html'],
          filesOnly: true
        }),
        expect.anything()
      )
      expect(callHostRoute).not.toHaveBeenCalled()
      expect(pathsExistMock).not.toHaveBeenCalled()
      expect(pathExistsMock).not.toHaveBeenCalled()
      expect(statRuntimePath).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('never falls back to client local stat when a paired-host out-of-workspace file is absent', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce([{ exists: false }])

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
      expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
      expect(callHostRoute).not.toHaveBeenCalled()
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

  it('batches 100 out-of-workspace paired-host links into 1 files.hostPathsExist RPC and 200 into 2', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_target, _method, params) => {
      const requested =
        params && typeof params === 'object' && 'paths' in params && Array.isArray(params.paths)
          ? params.paths.filter((p): p is string => typeof p === 'string')
          : []
      return requested.map((p) => ({ exists: p.endsWith('-0.txt') }))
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
      const links100 = Array.from({ length: 100 }, (_, i) =>
        linkFor(`/home/dev/reports/file-${i}.txt`)
      )
      for (const link of links100) {
        watcher.getSnapshot().check(link)
      }
      await flush()

      expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
      expect(callRuntimeRpc).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'environment', environmentId: 'env-remote' }),
        'files.hostPathsExist',
        expect.objectContaining({
          filesOnly: true,
          paths: expect.arrayContaining(['/home/dev/reports/file-0.txt'])
        }),
        expect.anything()
      )
      expect(callHostRoute).not.toHaveBeenCalled()
      expect(watcher.getSnapshot().check(links100[0]!)).toBe(true)
      expect(watcher.getSnapshot().check(links100[1]!)).toBe(false)

      vi.mocked(callRuntimeRpc).mockClear()
      const links200 = Array.from({ length: 200 }, (_, i) =>
        linkFor(`/home/dev/reports/second-${i}.txt`)
      )
      for (const link of links200) {
        watcher.getSnapshot().check(link)
      }
      await flush()

      expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
      expect(callHostRoute).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('returns false with 0 resolveTerminalPath calls when an older paired host lacks files.hostPathsExist', async () => {
    vi.mocked(runtimeEnvironmentSupportsCapabilities).mockResolvedValue([false])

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

      expect(watcher.getSnapshot().check(link)).toBe(false)
      expect(callHostRoute).not.toHaveBeenCalled()
      expect(callRuntimeRpc).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('caches method_not_found per host session so recheck makes 0 further RPCs until revision changes', async () => {
    vi.mocked(callRuntimeRpc).mockRejectedValueOnce(
      new RuntimeRpcCallError({
        id: 'req-1',
        ok: false,
        error: { code: 'method_not_found', message: 'Method not found' }
      })
    )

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
      const link = linkFor('/home/dev/reports/legacy-rpc.html')
      watcher.getSnapshot().check(link)
      await flush()

      expect(watcher.getSnapshot().check(link)).toBe(false)
      expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
      expect(callHostRoute).not.toHaveBeenCalled()

      // Recheck in the same host session: 0 further RPCs.
      existence.recheck()
      await flush()
      expect(callRuntimeRpc).toHaveBeenCalledTimes(1)

      // Host reconnect / re-pair bumps revision: re-probes once and succeeds.
      replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1, pairingRevision: 2 }])
      vi.mocked(callRuntimeRpc).mockResolvedValueOnce([{ exists: true }])
      existence.recheck()
      await flush()
      expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
      expect(watcher.getSnapshot().check(link)).toBe(true)
    } finally {
      unsubscribe()
    }
  })

  it('omits >4096-char paths before RPC without failing valid sibling paths in the same batch', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1, pairingRevision: 3 }])
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce([{ exists: true }])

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
      const oversized = linkFor(`/home/dev/reports/${'a'.repeat(4100)}.txt`)
      const valid = linkFor('/home/dev/reports/valid.txt')
      watcher.getSnapshot().check(oversized)
      watcher.getSnapshot().check(valid)
      await flush()

      expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
      expect(callRuntimeRpc).toHaveBeenCalledWith(
        expect.anything(),
        'files.hostPathsExist',
        expect.objectContaining({
          paths: ['/home/dev/reports/valid.txt']
        }),
        expect.anything()
      )
      expect(watcher.getSnapshot().check(oversized)).toBe(false)
      expect(watcher.getSnapshot().check(valid)).toBe(true)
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

  it('never probes local disk for paired-host paths outside worktreePath (such as taskFolderRoot siblings)', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValueOnce([{ exists: true }])
    const pathExists = vi.fn(async () => true)
    const existence = createNativeChatFileLinkExistence(
      {
        cwd: '/remote/task',
        worktreeId: 'wt-1',
        worktreePath: '/remote/task/orca',
        runtimeEnvironmentId: 'env-1',
        connectionId: null
      },
      pathExists
    )
    const watcher = existence.watch()
    const [outsideLink] = extractTerminalFileLinks('mobile-chat-review/grouping.html')
    const [insideLink] = extractTerminalFileLinks('orca/src/index.ts')

    expect(watcher.getSnapshot().check(outsideLink!)).toBe(false)
    expect(pathExists).not.toHaveBeenCalled()
    await flush()

    expect(pathExists).not.toHaveBeenCalled()
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'environment', environmentId: 'env-1' }),
      'files.hostPathsExist',
      expect.objectContaining({
        paths: ['/remote/task/mobile-chat-review/grouping.html'],
        filesOnly: true
      }),
      expect.anything()
    )

    watcher.getSnapshot().check(insideLink!)
    expect(pathExists).toHaveBeenCalledTimes(1)
    expect(pathExists).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: 'environment', environmentId: 'env-1' },
        worktreeId: 'wt-1',
        worktreePath: '/remote/task/orca'
      }),
      '/remote/task/orca/src/index.ts',
      true
    )
  })

  it('probes local paths resolved from taskFolderRoot on the local host', () => {
    useAppStore.setState({
      repos: [
        {
          id: 'repo-1',
          path: '/local/task/orca',
          displayName: 'orca',
          badgeColor: '#000000',
          addedAt: 0
        }
      ],
      worktreesByRepo: {
        'repo-1': [
          {
            id: 'repo-1::/local/task/orca',
            repoId: 'repo-1',
            path: '/local/task/orca',
            head: 'abc123',
            branch: 'refs/heads/feat',
            isBare: false,
            isMainWorktree: false,
            displayName: 'task',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            taskFolderRoot: '/local/task'
          }
        ]
      }
    })
    const pathExists = vi.fn(async () => true)
    const existence = createNativeChatFileLinkExistence(
      {
        cwd: '/local/task',
        worktreeId: 'repo-1::/local/task/orca',
        worktreePath: '/local/task/orca',
        runtimeEnvironmentId: null,
        connectionId: null
      },
      pathExists
    )
    const watcher = existence.watch()
    const [link] = extractTerminalFileLinks('mobile-chat-review/grouping.html')

    watcher.getSnapshot().check(link!)
    expect(pathExists).toHaveBeenCalledTimes(1)
    expect(pathExists).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: 'local' },
        worktreeId: 'repo-1::/local/task/orca',
        worktreePath: '/local/task/orca'
      }),
      '/local/task/mobile-chat-review/grouping.html',
      false
    )
  })
})
