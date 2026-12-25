import { afterEach, expect, it, vi } from 'vitest'
import type * as RuntimeEnvironmentRevision from '../../rpc/environment-revisions/runtime-environment-revision'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { clearLegacyQuickOpenInventoryCacheForTests } from './runtime-legacy-quick-open-inventory'
import { searchRuntimeFilePaths } from './runtime-file-search-client'

const host = vi.hoisted(() => ({ fileName: 'old-name.ts' }))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    if (method !== 'files.list') {
      throw new RuntimeRpcCallError({
        id: 'rpc-1',
        ok: false,
        error: { code: 'method_not_found', message: 'not found' }
      })
    }
    return {
      worktree: 'id:repo-1::/repo',
      rootPath: '/repo',
      totalCount: 1,
      truncated: false,
      files: [{ relativePath: host.fileName, basename: host.fileName, kind: 'text' }]
    }
  }
}))
vi.mock('../../rpc/environment-revisions/runtime-environment-revision', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeEnvironmentRevision>()),
  getRuntimeEnvironmentRevision: () => 1
}))

afterEach(() => {
  clearLegacyQuickOpenInventoryCacheForTests()
})

it('re-lists a cached legacy inventory only when the search asks for a refresh', async () => {
  const context = {
    target: { kind: 'environment' as const, environmentId: 'env-1' },
    worktreeId: 'repo-1::/repo',
    worktreePath: '/repo'
  }
  const search = async (refresh = false) =>
    (await searchRuntimeFilePaths(context, { query: 'name', limit: 32, refresh })).files

  expect(await search()).toEqual(['old-name.ts'])
  host.fileName = 'renamed-name.ts'
  expect(await search()).toEqual(['old-name.ts'])
  expect(await search(true)).toEqual(['renamed-name.ts'])
  expect(await search()).toEqual(['renamed-name.ts'])
})
