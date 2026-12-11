import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type * as UncAccessGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { IpcHandleListener } from '../../lazy-ipc-handle-group'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import { runBundledRipgrepTextSearch } from '../../../ripgrep/bundled-ripgrep-text-search'
import { listMarkdownDocuments } from './markdown-documents'
import { createLocalFilesystemProvider } from '../../../providers/filesystem/local-provider'
import { listQuickOpenFiles } from './filesystem-list-files'
import { searchQuickOpenFilePaths } from './filesystem-search-file-paths'
import { registerFilesystemContentSearchHandler } from './filesystem-content-search-handler'

// The leased running-distro read: W: maps into Ubuntu, which is stopped. Project runtimes are
// never consulted: rg runs on the host, so only the root's own share can touch a distro.
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof UncAccessGate>()
  return {
    ...actual,
    blockedWslDistroForPath: vi.fn(async (path: string) =>
      path.startsWith('W:\\') ? { distro: 'Ubuntu', state: 'stopped' as const } : null
    )
  }
})
// Every project has a WSL runtime, including Windows-drive ones; rg must ignore it.
vi.mock('../../worktrees/local-worktree-runtime-options', () => ({
  getLocalGitOptionsForRegisteredWorktree: () => ({ wslDistro: 'Ubuntu' })
}))
vi.mock('../access/filesystem-auth', () => ({
  resolveAuthorizedPath: vi.fn(async (path: string) => path)
}))
vi.mock('../access/local-file-access-resolution', () => ({
  resolveDesktopAuthorizedPath: vi.fn(async (path: string) => path)
}))
vi.mock('../../../ripgrep/bundled-ripgrep-spawn', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnBundledRipgrep: vi.fn(() => {
    throw new Error('rg spawned')
  })
}))
vi.mock('../../../ripgrep/bundled-ripgrep-text-search', () => ({
  runBundledRipgrepTextSearch: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
}))
vi.mock('./markdown-documents', () => ({ listMarkdownDocuments: vi.fn(async () => []) }))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads no store field once project options are mocked.
const store = {} as RuntimeStore
const bridgeProject = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\src\\proj'
const mappedProject = 'W:\\home\\qa\\src\\proj'
const driveProject = 'C:\\src\\proj'
const offlineCode = 'WSL_BRIDGE_OFFLINE'
const stoppedHint = "WSL distro 'Ubuntu' is not running. Open a terminal in it to start it."
const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.clearAllMocks()
})

describe('rg in a project opened through the WSL bridge', () => {
  it('refuses Quick Open listing and path search as offline, asking WSL nothing', async () => {
    await expect(listQuickOpenFiles(bridgeProject, store)).rejects.toThrow(offlineCode)
    await expect(
      searchQuickOpenFilePaths(bridgeProject, store, { query: 'readme', limit: 20 })
    ).rejects.toThrow(offlineCode)
    expect(blockedWslDistroForPath).not.toHaveBeenCalled()
    expect(spawnBundledRipgrep).not.toHaveBeenCalled()
  })

  it('refuses Explorer content search as offline', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    registerFilesystemContentSearchHandler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the search handler reads only store and activeTextSearches.
      { store, activeTextSearches: new Map() } as unknown as FilesystemHandlerContext,
      { handle: (channel, listener) => handlers.set(channel, listener) }
    )
    const search = handlers.get('fs:search')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never reads the event for a refused search.
    const event = { sender: { id: 1 } } as never
    await expect(search?.(event, { rootPath: bridgeProject, query: 'todo' })).rejects.toThrow(
      offlineCode
    )
    await search?.(event, { rootPath: driveProject, query: 'todo' })
    expect(runBundledRipgrepTextSearch).toHaveBeenCalledTimes(1)
  })

  it("refuses the runtime provider's search and markdown listing as offline", async () => {
    const provider = createLocalFilesystemProvider({
      requireStore: () => store,
      resolveAuthorizedPath: async (path) => path
    })
    await expect(
      provider.search({ rootPath: bridgeProject, query: 'todo', maxResults: 10 })
    ).rejects.toThrow(offlineCode)
    await expect(provider.listMarkdownDocuments(bridgeProject)).rejects.toThrow(offlineCode)
    expect(runBundledRipgrepTextSearch).not.toHaveBeenCalled()
    expect(listMarkdownDocuments).not.toHaveBeenCalled()
  })
})

describe('rg in a Windows-drive project', () => {
  it('runs host rg even with a WSL runtime, symlink-following included', async () => {
    await listQuickOpenFiles(driveProject, store).catch(() => {})
    await listQuickOpenFiles(
      driveProject,
      store,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { followSymlinks: true }
    ).catch(() => {})
    expect(spawnBundledRipgrep).toHaveBeenCalledTimes(2)
    for (const [, options] of vi.mocked(spawnBundledRipgrep).mock.calls) {
      expect(options).toEqual({ cwd: driveProject, stdio: ['ignore', 'pipe', 'pipe'] })
    }
  })

  it('still waits on a stopped distro behind a mapped drive, without running rg', async () => {
    await expect(listQuickOpenFiles(mappedProject, store)).rejects.toThrow(stoppedHint)
    expect(spawnBundledRipgrep).not.toHaveBeenCalled()
  })
})
