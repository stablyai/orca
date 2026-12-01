// @vitest-environment happy-dom
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { defaultFileSearchState } from '@/store/slices/editor/search/file-search-state'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeRpcSuccess } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeTerminalPathResolution } from '../../../../../../shared/terminal/runtime-terminal-file-path'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { makeRepo } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import { openTerminalFilePath } from './terminal-file-open-request'

const SOURCE = 'repo-1::/remote/source'
const TARGET = 'repo-1::/remote/target'
const TARGET_ROOT = '/remote/target'
const ENVIRONMENT = 'folder-host'
const HOST = 'runtime:folder-host'

function selectWorkspace(worktreeId: string, host: ExecutionHostId | null): void {
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceKey: worktreeWorkspaceKey(worktreeId),
    activeWorkspaceExecutionHostId: host
  })
}

function startCreation(): void {
  useAppStore.setState({
    activePendingCreationId: 'c1',
    pendingWorktreeCreations: { c1: makePendingWorktreeCreation() }
  })
}

function sidebarOwnership() {
  const s = useAppStore.getState()
  return {
    activeView: s.activeView,
    activeRepoId: s.activeRepoId,
    activeWorktreeId: s.activeWorktreeId,
    activeWorkspaceKey: s.activeWorkspaceKey,
    activeWorkspaceExecutionHostId: s.activeWorkspaceExecutionHostId,
    activePendingCreationId: s.activePendingCreationId,
    pendingWorktreeCreations: s.pendingWorktreeCreations,
    rightSidebarOpen: s.rightSidebarOpen,
    rightSidebarTab: s.rightSidebarTab,
    rightSidebarEffectiveTab: s.rightSidebarEffectiveTab,
    rightSidebarExplorerView: s.rightSidebarExplorerView,
    rightSidebarRouteRequestId: s.rightSidebarRouteRequestId,
    rightSidebarExplorerViewByWorktree: s.rightSidebarExplorerViewByWorktree,
    fileSearchStateByWorktree: s.fileSearchStateByWorktree,
    pendingExplorerReveal: s.pendingExplorerReveal
  }
}

function openRemoteFolder(path: string, relativePath: string) {
  const requested = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<RuntimeRpcSuccess<RuntimeTerminalPathResolution>>()
  let requestedPath = false
  const onOpenFailure = vi.fn()
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      call: ({ method }: { method: string }) => {
        if (method === 'status.get') {
          return Promise.resolve(createCompatibleRuntimeStatusResponse())
        }
        if (method === 'files.resolveTerminalPath') {
          requestedPath = true
          requested.resolve()
          return reply.promise
        }
        if (method === 'worktree.activate') {
          // Host graph sync is independent of the renderer's synchronous selection and reveal.
          return new Promise(() => {})
        }
        throw new Error(`Unexpected host method: ${method}`)
      }
    }
  })
  openTerminalFilePath(path, null, null, {
    worktreeId: SOURCE,
    worktreePath: '/remote/source',
    runtimeEnvironmentId: ENVIRONMENT,
    onOpenFailure
  })
  return {
    requested: requested.promise,
    requestedPath: () => requestedPath,
    onOpenFailure,
    deliver: () =>
      reply.resolve({
        id: 'folder',
        ok: true,
        result: {
          worktree: TARGET,
          relativePath,
          absolutePath: relativePath ? `${TARGET_ROOT}/${relativePath}` : TARGET_ROOT,
          exists: true,
          isDirectory: true
        },
        _meta: { runtimeId: 'remote-runtime' }
      })
  }
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const repo = makeRepo()
  useAppStore.setState({
    activeView: 'terminal',
    activeRepoId: repo.id,
    repos: [repo, { ...repo, executionHostId: HOST }],
    worktreesByRepo: {
      [repo.id]: [
        makeWorktree({ id: SOURCE, repoId: repo.id, path: '/remote/source', hostId: HOST }),
        makeWorktree({ id: TARGET, repoId: repo.id, path: TARGET_ROOT, hostId: HOST }),
        makeWorktree({ id: TARGET, repoId: repo.id, path: TARGET_ROOT, hostId: 'local' })
      ]
    },
    rightSidebarOpen: false,
    rightSidebarTab: 'source-control',
    rightSidebarExplorerView: 'search',
    rightSidebarExplorerViewByWorktree: { [SOURCE]: 'search', [TARGET]: 'search' },
    fileSearchStateByWorktree: {
      [SOURCE]: { ...defaultFileSearchState(), query: 'source query' },
      [TARGET]: { ...defaultFileSearchState(), query: 'target query' }
    }
  })
  selectWorkspace(SOURCE, HOST)
})

afterEach(() => vi.unstubAllGlobals())

describe('remote terminal folder links during worktree creation', () => {
  it.each([
    { label: 'different workspace', activeId: SOURCE, activeHost: HOST, relativePath: 'src' },
    {
      label: 'same ID on another host',
      activeId: TARGET,
      activeHost: 'local',
      relativePath: 'src'
    },
    {
      label: 'same ID without an active host',
      activeId: TARGET,
      activeHost: null,
      relativePath: 'src'
    },
    { label: 'host-resolved workspace root', activeId: SOURCE, activeHost: HOST, relativePath: '' }
  ] as const)('drops the delayed reply: $label', async ({ activeId, activeHost, relativePath }) => {
    selectWorkspace(activeId, activeHost)
    const open = openRemoteFolder(relativePath ? '~/target/src' : '~/target', relativePath)
    await open.requested
    startCreation()
    const before = sidebarOwnership()

    open.deliver()
    // Let the reply pass through the void click handler's promise continuations.
    await setImmediate()
    expect(sidebarOwnership()).toEqual(before)
    expect(open.onOpenFailure).not.toHaveBeenCalled()

    useAppStore.getState().removePendingWorktreeCreation('c1')
    await setImmediate()
    expect(sidebarOwnership()).toEqual({
      ...before,
      activePendingCreationId: null,
      pendingWorktreeCreations: {}
    })
  })

  it('keeps creation selected when a catalog-known remote root resumes its click', async () => {
    const open = openRemoteFolder(TARGET_ROOT, '')
    startCreation()
    const before = sidebarOwnership()
    await setImmediate()
    expect(open.requestedPath()).toBe(false)
    expect(sidebarOwnership()).toEqual(before)
    expect(open.onOpenFailure).not.toHaveBeenCalled()

    useAppStore.getState().removePendingWorktreeCreation('c1')
    const next = openRemoteFolder(TARGET_ROOT, '')
    await setImmediate()
    expect(next.requestedPath()).toBe(false)
    expect(sidebarOwnership()).toMatchObject({
      activeWorktreeId: TARGET,
      activeWorkspaceExecutionHostId: HOST,
      rightSidebarOpen: false,
      pendingExplorerReveal: null
    })
  })

  it('activates the resolved owner and queues the folder reveal outside creation', async () => {
    const open = openRemoteFolder('~/target/src', 'src')
    await open.requested
    open.deliver()
    await setImmediate()

    const after = sidebarOwnership()
    expect(after.activeWorktreeId).toBe(TARGET)
    expect(after.activeWorkspaceKey).toBe(worktreeWorkspaceKey(TARGET))
    expect(after.activeWorkspaceExecutionHostId).toBe(HOST)
    expect(after.rightSidebarOpen).toBe(true)
    expect(after.rightSidebarTab).toBe('explorer')
    expect(after.rightSidebarExplorerViewByWorktree).toEqual({
      [SOURCE]: 'search',
      [TARGET]: 'files'
    })
    expect(after.fileSearchStateByWorktree[TARGET]?.query).toBe('target query')
    expect(after.pendingExplorerReveal).toMatchObject({
      worktreeId: TARGET,
      filePath: '/remote/target/src'
    })
  })
})
