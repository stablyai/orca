import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type * as UncAccessGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import { listQuickOpenFiles } from './filesystem-list-files'
import { searchQuickOpenFilePaths } from './filesystem-search-file-paths'

// The leased running-distro read: Ubuntu is stopped; any other path is not in a distro.
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof UncAccessGate>()
  return {
    ...actual,
    blockedWslDistroForPath: vi.fn(async (path: string) =>
      path.toLowerCase().startsWith('\\\\wsl.localhost\\ubuntu\\')
        ? { distro: 'Ubuntu', state: 'stopped' as const }
        : null
    )
  }
})
vi.mock('../access/filesystem-auth', () => ({
  resolveAuthorizedPath: vi.fn(async (path: string) => path)
}))
vi.mock('../../../ripgrep/bundled-ripgrep-spawn', () => ({
  spawnBundledRipgrep: vi.fn(() => {
    throw new Error('rg spawned')
  })
}))

// No projects: the root's own path decides the distro.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads no store field when it has no projects.
const store = {} as RuntimeStore
const stoppedProject = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\src\\proj'

afterEach(() => {
  vi.mocked(spawnBundledRipgrep).mockClear()
})

describe('file listing for a WSL project whose distro is stopped', () => {
  it('lists nothing and says the distro is stopped, without running rg (the "+" menu search)', async () => {
    await expect(listQuickOpenFiles(stoppedProject, store)).rejects.toThrow(
      "WSL distro 'Ubuntu' is not running. Open a terminal in it to start it."
    )
    expect(spawnBundledRipgrep).not.toHaveBeenCalled()
  })

  it('searches no paths and runs no rg (quick open path search)', async () => {
    await expect(
      searchQuickOpenFilePaths(stoppedProject, store, { query: 'readme', limit: 20 })
    ).rejects.toThrow('is not running')
    expect(spawnBundledRipgrep).not.toHaveBeenCalled()
  })

  it('still runs rg for a root outside any stopped distro', async () => {
    await listQuickOpenFiles('/repo', store).catch(() => {})
    expect(spawnBundledRipgrep).toHaveBeenCalled()
  })
})
