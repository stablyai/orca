import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchPluginInstallStats, PluginInstallStatsService } from './plugin-install-stats-service'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('does not fetch or expose upstream plugin install counts', async () => {
  const pluginsDataDir = await mkdtemp(join(tmpdir(), 'orca-plugin-stats-'))
  roots.push(pluginsDataDir)
  const fetcher = vi.fn<() => Promise<never>>()
  const service = new PluginInstallStatsService({
    pluginsDataDir,
    isFetchAllowed: () => true,
    fetcher
  })

  await expect(service.getInstallCounts()).resolves.toEqual({})
  expect(fetcher).not.toHaveBeenCalled()

  const networkFetch = vi.fn()
  await expect(
    fetchPluginInstallStats(networkFetch, 'https://orca.dev/plugins/stats.json')
  ).rejects.toThrow('Upstream plugin install statistics are not configured for this build.')
  expect(networkFetch).not.toHaveBeenCalled()
})
