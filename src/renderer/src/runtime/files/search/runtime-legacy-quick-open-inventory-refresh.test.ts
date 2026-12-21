import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as RuntimeEnvironmentRevision from '../../rpc/environment-revisions/runtime-environment-revision'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import {
  clearLegacyQuickOpenInventoryCacheForTests,
  searchLegacyQuickOpenInventory
} from './runtime-legacy-quick-open-inventory'
import { searchRuntimeFilePaths } from './runtime-file-search-client'

const rpc = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn()
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => rpc)
vi.mock('../../rpc/environment-revisions/runtime-environment-revision', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeEnvironmentRevision>()
  return {
    ...actual,
    getRuntimeEnvironmentRevision: () => 1
  }
})

const TARGET = { kind: 'environment' as const, environmentId: 'env-16213' }
const WORKTREE_ID = 'repo-1::/repo'

function inventory(relativePath: string) {
  const basename = relativePath.split('/').pop() ?? relativePath
  return {
    worktree: `id:${WORKTREE_ID}`,
    rootPath: '/repo',
    totalCount: 1,
    truncated: false,
    files: [{ relativePath, basename, kind: 'text' as const }]
  }
}

afterEach(() => {
  clearLegacyQuickOpenInventoryCacheForTests()
  rpc.callRuntimeRpc.mockReset()
})

describe('legacy quick-open inventory refresh (#16213)', () => {
  it('reuses the 30s cached inventory on ordinary searches and refetches on refresh: true', async () => {
    rpc.callRuntimeRpc
      .mockResolvedValueOnce(inventory('old-name.ts'))
      .mockResolvedValueOnce(inventory('renamed-name.ts'))

    const first = await searchLegacyQuickOpenInventory({
      target: TARGET,
      worktreeSelector: `id:${WORKTREE_ID}`,
      query: 'name',
      limit: 32,
      worktreePath: '/repo',
      excludePaths: undefined
    })
    expect(first.files).toEqual(['old-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(1)

    const cached = await searchLegacyQuickOpenInventory({
      target: TARGET,
      worktreeSelector: `id:${WORKTREE_ID}`,
      query: 'name',
      limit: 32,
      worktreePath: '/repo',
      excludePaths: undefined
    })
    expect(cached.files).toEqual(['old-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(1)

    const refreshed = await searchLegacyQuickOpenInventory({
      target: TARGET,
      worktreeSelector: `id:${WORKTREE_ID}`,
      query: 'name',
      limit: 32,
      worktreePath: '/repo',
      excludePaths: undefined,
      refresh: true
    })
    expect(refreshed.files).toEqual(['renamed-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(2)
  })

  it('bypasses the settled cache on legacy hosts in searchRuntimeFilePaths when refresh is true', async () => {
    rpc.callRuntimeRpc
      .mockRejectedValueOnce(
        new RuntimeRpcCallError({
          id: 'rpc-1',
          ok: false,
          error: { code: 'method_not_found', message: 'not found' }
        })
      )
      .mockResolvedValueOnce(inventory('old-name.ts'))
      .mockResolvedValueOnce(inventory('renamed-name.ts'))

    const first = await searchRuntimeFilePaths(
      { target: TARGET, worktreeId: WORKTREE_ID, worktreePath: '/repo' },
      { query: 'name', limit: 32 }
    )
    expect(first.files).toEqual(['old-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(2)
    expect(rpc.callRuntimeRpc.mock.calls[0]?.[1]).toBe('files.searchPaths')
    expect(rpc.callRuntimeRpc.mock.calls[1]?.[1]).toBe('files.list')

    const cached = await searchRuntimeFilePaths(
      { target: TARGET, worktreeId: WORKTREE_ID, worktreePath: '/repo' },
      { query: 'name', limit: 32 }
    )
    expect(cached.files).toEqual(['old-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(2)

    const refreshed = await searchRuntimeFilePaths(
      { target: TARGET, worktreeId: WORKTREE_ID, worktreePath: '/repo' },
      { query: 'name', limit: 32, refresh: true }
    )
    expect(refreshed.files).toEqual(['renamed-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(3)
    expect(rpc.callRuntimeRpc.mock.calls[2]?.[1]).toBe('files.list')
  })

  it('bypasses pending inventory loads when refresh is true', async () => {
    let resolveStale!: (value: ReturnType<typeof inventory>) => void
    let resolveFresh!: (value: ReturnType<typeof inventory>) => void
    const staleLoad = new Promise<ReturnType<typeof inventory>>((resolve) => {
      resolveStale = resolve
    })
    const freshLoad = new Promise<ReturnType<typeof inventory>>((resolve) => {
      resolveFresh = resolve
    })
    rpc.callRuntimeRpc.mockReturnValueOnce(staleLoad).mockReturnValueOnce(freshLoad)

    const initialPromise = searchLegacyQuickOpenInventory({
      target: TARGET,
      worktreeSelector: `id:${WORKTREE_ID}`,
      query: 'name',
      limit: 32,
      worktreePath: '/repo',
      excludePaths: undefined
    })
    const refreshedPromise = searchLegacyQuickOpenInventory({
      target: TARGET,
      worktreeSelector: `id:${WORKTREE_ID}`,
      query: 'name',
      limit: 32,
      worktreePath: '/repo',
      excludePaths: undefined,
      refresh: true
    })
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(2)

    resolveFresh(inventory('renamed-name.ts'))
    resolveStale(inventory('old-name.ts'))
    const [initial, refreshed] = await Promise.all([initialPromise, refreshedPromise])
    expect(initial.files).toEqual(['old-name.ts'])
    expect(refreshed.files).toEqual(['renamed-name.ts'])

    const subsequent = await searchLegacyQuickOpenInventory({
      target: TARGET,
      worktreeSelector: `id:${WORKTREE_ID}`,
      query: 'name',
      limit: 32,
      worktreePath: '/repo',
      excludePaths: undefined
    })
    expect(subsequent.files).toEqual(['renamed-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(2)
  })

  it('invalidates cached legacy inventory before an abortable includeIgnored: false probe', async () => {
    const controller = new AbortController()
    const abortError = new DOMException('Aborted', 'AbortError')
    rpc.callRuntimeRpc
      .mockRejectedValueOnce(
        new RuntimeRpcCallError({
          id: 'rpc-1',
          ok: false,
          error: { code: 'method_not_found', message: 'not found' }
        })
      )
      .mockResolvedValueOnce(inventory('old-name.ts'))
      .mockImplementationOnce(async () => {
        controller.abort()
        throw abortError
      })
      .mockRejectedValueOnce(
        new RuntimeRpcCallError({
          id: 'rpc-2',
          ok: false,
          error: { code: 'method_not_found', message: 'not found' }
        })
      )
      .mockResolvedValueOnce(inventory('renamed-name.ts'))

    const first = await searchRuntimeFilePaths(
      { target: TARGET, worktreeId: WORKTREE_ID, worktreePath: '/repo' },
      { query: 'name', limit: 32 }
    )
    expect(first.files).toEqual(['old-name.ts'])

    await expect(
      searchRuntimeFilePaths(
        { target: TARGET, worktreeId: WORKTREE_ID, worktreePath: '/repo' },
        {
          query: 'name',
          limit: 32,
          includeIgnored: false,
          allowLegacyIncludeIgnored: true,
          refresh: true,
          signal: controller.signal
        }
      )
    ).rejects.toThrow('Aborted')

    const replacement = await searchRuntimeFilePaths(
      { target: TARGET, worktreeId: WORKTREE_ID, worktreePath: '/repo' },
      {
        query: 'name',
        limit: 32,
        includeIgnored: false,
        allowLegacyIncludeIgnored: true
      }
    )
    expect(replacement.files).toEqual(['renamed-name.ts'])
    expect(rpc.callRuntimeRpc).toHaveBeenCalledTimes(5)
    expect(rpc.callRuntimeRpc.mock.calls[4]?.[1]).toBe('files.list')
  })

  it('rejects an already-aborted caller before starting a forced inventory load', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      searchLegacyQuickOpenInventory({
        target: TARGET,
        worktreeSelector: `id:${WORKTREE_ID}`,
        query: 'name',
        limit: 32,
        worktreePath: '/repo',
        excludePaths: undefined,
        refresh: true,
        signal: controller.signal
      })
    ).rejects.toThrow()
    expect(rpc.callRuntimeRpc).not.toHaveBeenCalled()
  })
})
