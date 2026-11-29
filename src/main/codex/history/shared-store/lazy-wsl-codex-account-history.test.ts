import { describe, expect, it, vi } from 'vitest'
import { LazyWslCodexAccountHistoryLaunches } from './lazy-wsl-codex-account-history'

const launches = vi.hoisted(() => ({ importSource: vi.fn() }))

vi.mock('./wsl-codex-account-history', () => ({
  WslCodexAccountHistoryLaunches: class {
    importSource = launches.importSource
  }
}))

describe('LazyWslCodexAccountHistoryLaunches', () => {
  it('loads the guest history importer for a configured WSL source', async () => {
    const target = {
      distro: 'Ubuntu',
      sourceHome: '/mnt/history/.codex',
      storeHome: '/home/orca/.codex'
    }

    new LazyWslCodexAccountHistoryLaunches().importSource(target)

    await vi.waitFor(() => expect(launches.importSource).toHaveBeenCalledWith(target))
  })
})
