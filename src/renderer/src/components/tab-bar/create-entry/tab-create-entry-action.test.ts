import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeTerminalPathResolution } from '#shared/terminal/runtime-terminal-file-path'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store/index'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { openTabBarEntry } from './tab-create-entry-action'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: vi.fn()
}))

afterEach(() => {
  vi.resetAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps the current file active when the omnibox is dismissed during remote path resolution', async () => {
  const worktreeId = 'repo1::/repo1'
  const worktree = makeWorktree({
    id: worktreeId,
    repoId: TEST_REPO.id,
    path: '/repo1',
    hostId: 'runtime:box',
    runtimeOwnerEnvironmentId: 'box'
  })
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: 'runtime:box',
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'box' })],
    repos: [{ ...TEST_REPO, executionHostId: 'runtime:box' }],
    worktreesByRepo: { repo1: [worktree] }
  })
  useAppStore.getState().openFile({
    worktreeId,
    runtimeEnvironmentId: 'box',
    filePath: '/repo1/current.ts',
    relativePath: 'current.ts',
    language: 'typescript',
    mode: 'edit'
  })

  const started = Promise.withResolvers<void>()
  const resolution = Promise.withResolvers<RuntimeTerminalPathResolution>()
  vi.mocked(callRuntimeRpc).mockImplementationOnce((_target, method) => {
    if (method !== 'files.resolveTerminalPath') {
      throw new Error(`Unexpected RPC: ${method}`)
    }
    started.resolve()
    return resolution.promise
  })
  let current = true
  const opening = openTabBarEntry({
    worktreeId,
    groupId: 'group-1',
    query: '/repo1/next.ts',
    classification: { kind: 'absolute-file', filePath: '/repo1/next.ts' },
    fileList: { files: [], loading: false, loadError: null },
    isCurrent: () => current
  })
  await Promise.race([started.promise, opening])
  current = false
  resolution.resolve({
    worktree: worktreeId,
    absolutePath: '/repo1/next.ts',
    relativePath: 'next.ts',
    exists: true,
    isDirectory: false
  })
  await Promise.allSettled([opening])

  const { openFiles, activeFileId } = useAppStore.getState()
  expect(openFiles.map((file) => file.filePath)).toEqual(['/repo1/current.ts'])
  expect(openFiles.find((file) => file.id === activeFileId)?.filePath).toBe('/repo1/current.ts')
})
