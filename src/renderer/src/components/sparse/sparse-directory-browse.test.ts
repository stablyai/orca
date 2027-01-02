import { afterEach, expect, it, vi } from 'vitest'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { getWorktreeSymlinkPathFilterState } from '@/lib/directory-input/directory-path-suggestion-filter'
import { readSparseBrowseDirectories } from './sparse-directory-browse'
import { parseSparseDirectoryEntryInput } from './sparse-directory-entry-input'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc
}))

afterEach(() => {
  clearRuntimeCompatibilityCache('build-box')
  vi.unstubAllGlobals()
})

it('reads the selected project host when different hosts have the same checkout path', async () => {
  const dirPath = '/work/app/packages'
  const entries = (name: string) => [
    { name, isDirectory: true, isSymlink: false },
    { name: '.git', isDirectory: true, isSymlink: false },
    { name: 'readme.md', isDirectory: false, isSymlink: false }
  ]
  const listing = (name: string) => ({
    resolvedPath: dirPath,
    pathFlavor: 'posix',
    entries: entries(name)
  })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async ({ method, selector }: { method: string; selector: string }) => {
          expect({ method, selector }).toEqual({ method: 'status.get', selector: 'build-box' })
          return createCompatibleRuntimeStatusResponse('build-box')
        }
      },
      fs: {
        readDir: async (args: { dirPath: string; connectionId?: string }) => {
          expect(args).toEqual({ dirPath })
          return entries('desktop-lib')
        }
      },
      ssh: {
        browseDir: async (args: { targetId: string; dirPath: string }) => {
          expect(args).toEqual({ targetId: 'developer', dirPath })
          return listing('direct-ssh-lib')
        }
      }
    }
  })
  callRuntimeRpc.mockImplementation(async (target, method, params) => {
    expect(target).toEqual({ kind: 'environment', environmentId: 'build-box' })
    if (method === 'files.browseServerDir') {
      expect(params).toEqual({ path: dirPath })
      return listing('server-lib')
    }
    expect(method).toBe('ssh.browseDir')
    expect(params).toEqual({ targetId: 'nested-build', dirPath })
    return listing('nested-ssh-lib')
  })

  await expect(
    readSparseBrowseDirectories('/work/app', 'packages', 'runtime:build-box')
  ).resolves.toEqual(['server-lib'])
  await expect(
    readSparseBrowseDirectories('/work/app', 'packages', 'ssh:developer')
  ).resolves.toEqual(['direct-ssh-lib'])
  await expect(
    readSparseBrowseDirectories('/work/app', 'packages', 'runtime:build-box', 'nested-build')
  ).resolves.toEqual(['nested-ssh-lib'])
  await expect(readSparseBrowseDirectories('/work/app', 'packages', 'local')).resolves.toEqual([
    'desktop-lib'
  ])
})

it('preserves leading slashes for sparse directory validation while keeping symlink defaults', () => {
  const sparse = getWorktreeSymlinkPathFilterState({
    query: '  /tmp/assets',
    suggestions: [{ name: 'tmp/assets', isDirectory: true }],
    existingPaths: ['tmp/assets'],
    stripLeadingSlashes: false
  })
  expect(sparse.queryTrimmed).toBe('/tmp/assets')
  expect(sparse.showLiteralItem).toBe(true)
  expect(parseSparseDirectoryEntryInput(sparse.queryTrimmed)).toEqual({
    entries: [],
    error: 'Use repo-relative directories, not root, absolute paths, or parent segments.'
  })

  const root = getWorktreeSymlinkPathFilterState({
    query: '///',
    suggestions: [{ name: 'packages', isDirectory: true }],
    existingPaths: [],
    stripLeadingSlashes: false
  })
  expect(root.queryTrimmed).toBe('///')
  expect(root.filtered).toEqual([])
  expect(root.showLiteralItem).toBe(true)
  expect(parseSparseDirectoryEntryInput(root.queryTrimmed).error).toBe(
    'Use repo-relative directories, not root, absolute paths, or parent segments.'
  )

  const symlinkDefault = getWorktreeSymlinkPathFilterState({
    query: '/tmp/assets',
    suggestions: [],
    existingPaths: []
  })
  expect(symlinkDefault.queryTrimmed).toBe('tmp/assets')
})
