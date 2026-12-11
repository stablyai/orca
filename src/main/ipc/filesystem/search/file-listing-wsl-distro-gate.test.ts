import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type * as UncAccessGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { IpcHandleListener } from '../../lazy-ipc-handle-group'
import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import { runBundledRipgrepTextSearch } from '../../../ripgrep/bundled-ripgrep-text-search'
import { listMarkdownDocuments } from './markdown-documents'
import { createLocalFilesystemProvider } from '../../../providers/filesystem/local-provider'
import { listQuickOpenFiles } from './filesystem-list-files'
import { searchQuickOpenFilePaths } from './filesystem-search-file-paths'
import { registerFilesystemContentSearchHandler } from './filesystem-content-search-handler'

// The leased running-distro read: Ubuntu is stopped. A path touches it when it is in its share;
// the second argument is the distro wsl.exe would run in.
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof UncAccessGate>()
  return {
    ...actual,
    blockedWslDistroForPath: vi.fn(async (path: string, wslDistro?: string | null) => {
      return path.toLowerCase().startsWith('\\\\wsl.localhost\\ubuntu\\') || wslDistro === 'Ubuntu'
        ? { distro: 'Ubuntu', state: 'stopped' as const }
        : null
    })
  }
})
// Every project runs in the stopped Ubuntu runtime, including Windows-drive ones.
vi.mock('../../worktrees/local-worktree-runtime-options', () => ({
  getLocalGitOptionsForRegisteredWorktree: () => ({ wslDistro: 'Ubuntu' })
}))
vi.mock('../access/filesystem-auth', () => ({
  resolveAuthorizedPath: vi.fn(async (path: string) => path)
}))
vi.mock('../access/local-file-access-resolution', () => ({
  resolveDesktopAuthorizedPath: vi.fn(async (path: string) => path)
}))
vi.mock('../../../ripgrep/bundled-ripgrep-spawn', () => ({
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
const stoppedProject = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\src\\proj'
const driveProject = 'C:\\src\\proj'
const stoppedHint = "WSL distro 'Ubuntu' is not running. Open a terminal in it to start it."

afterEach(() => {
  vi.clearAllMocks()
})

describe('file listing for a WSL project whose distro is stopped', () => {
  it('lists nothing and says the distro is stopped, without running rg (the "+" menu search)', async () => {
    await expect(listQuickOpenFiles(stoppedProject, store)).rejects.toThrow(stoppedHint)
    expect(spawnBundledRipgrep).not.toHaveBeenCalled()
  })

  it('searches no paths and runs no rg (quick open path search)', async () => {
    await expect(
      searchQuickOpenFilePaths(stoppedProject, store, { query: 'readme', limit: 20 })
    ).rejects.toThrow(stoppedHint)
    expect(spawnBundledRipgrep).not.toHaveBeenCalled()
  })

  // Host rg reads a Windows drive root; only a symlink-following listing runs in the guest.
  it('still lists a Windows-drive project whose runtime distro is stopped', async () => {
    await listQuickOpenFiles(driveProject, store).catch(() => {})
    expect(spawnBundledRipgrep).toHaveBeenCalled()
    await expect(
      listQuickOpenFiles(
        driveProject,
        store,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          followSymlinks: true
        }
      )
    ).rejects.toThrow(stoppedHint)
  })

  it('runs no content search in the stopped distro (Explorer search)', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    registerFilesystemContentSearchHandler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the search handler reads only store and activeTextSearches.
      { store, activeTextSearches: new Map() } as unknown as FilesystemHandlerContext,
      { handle: (channel, listener) => handlers.set(channel, listener) }
    )
    const search = handlers.get('fs:search')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never reads the event for a refused search.
    const event = { sender: { id: 1 } } as never
    await expect(search?.(event, { rootPath: stoppedProject, query: 'todo' })).rejects.toThrow(
      stoppedHint
    )
    await search?.(event, { rootPath: driveProject, query: 'todo' })
    expect(runBundledRipgrepTextSearch).toHaveBeenCalledTimes(1)
  })

  it("refuses the runtime provider's search and markdown listing", async () => {
    const provider = createLocalFilesystemProvider({
      requireStore: () => store,
      resolveAuthorizedPath: async (path) => path
    })
    await expect(
      provider.search({ rootPath: stoppedProject, query: 'todo', maxResults: 10 })
    ).rejects.toThrow(stoppedHint)
    await expect(provider.listMarkdownDocuments(stoppedProject)).rejects.toThrow(stoppedHint)
    expect(runBundledRipgrepTextSearch).not.toHaveBeenCalled()
    expect(listMarkdownDocuments).not.toHaveBeenCalled()
  })
})
