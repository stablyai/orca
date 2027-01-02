import { describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_INSTALL_FAILED_CODE,
  PluginCliError
} from '#shared/plugins/approval/plugin-cli-approval'
import { COMMUNITY_MARKETPLACE_GIT_SOURCE } from '#shared/plugins/catalog/plugin-install-link'
import type { PluginLockEntry } from '#shared/plugins/installation/plugin-install-lockfile'
import type { PluginMarketplaceSourceState } from '../catalog/plugin-marketplace-projection'
import { catalogUpdateCandidate, type PluginCliCatalogs } from './plugin-cli-catalog-candidates'
import type { PluginCliCandidateHost } from './plugin-cli-install-candidates'

const HOST: PluginCliCandidateHost = {
  userDataPath: '/tmp/orca-test',
  hostVersion: '1.4.329',
  executionHost: 'local machine',
  blockedPluginReason: () => null
}

const COMMUNITY_STATE: PluginMarketplaceSourceState = {
  id: 'community',
  source: COMMUNITY_MARKETPLACE_GIT_SOURCE,
  official: false,
  stale: false,
  error: null,
  marketplace: {
    name: 'Orca Community Plugins',
    owner: 'stablyai',
    fetchedAt: '2027-01-01T00:00:00.000Z',
    commit: 'abc1234',
    plugins: []
  }
}

const LOCK_ENTRY: PluginLockEntry = {
  pluginKey: 'timofeevx.python-test-explorer',
  version: '0.14.5',
  contentHash: 'sha256:0000',
  consentFingerprint: 'fp-0',
  resolvedCommit: 'deadbeef',
  source: {
    kind: 'marketplace',
    marketplace: {
      ...COMMUNITY_MARKETPLACE_GIT_SOURCE,
      resolvedCommit: 'abc1234'
    },
    plugin: {
      kind: 'git',
      url: 'https://github.com/stablyai/orca-community-mirror.git',
      ref: 'timofeevx/python-test-explorer/0.14.5'
    }
  }
}

function makeCatalogs(refreshed: PluginMarketplaceSourceState): PluginCliCatalogs {
  return {
    marketplace: {
      listSources: vi.fn().mockResolvedValue([COMMUNITY_STATE]),
      listPlugins: vi.fn().mockResolvedValue([]),
      findPlugin: vi.fn().mockResolvedValue(null),
      refreshSource: vi.fn().mockResolvedValue(refreshed),
      refreshAll: vi.fn().mockResolvedValue([refreshed]),
      addSource: vi.fn(),
      removeSource: vi.fn()
    },
    installer: {
      preview: vi.fn(),
      install: vi.fn(),
      previewInstalledUpdate: vi.fn(),
      readInstallLockfile: vi.fn()
    }
  }
}

describe('catalogUpdateCandidate', () => {
  it('throws a PluginCliError when refreshSource returns a stale state with an error', async () => {
    const catalogs = makeCatalogs({
      ...COMMUNITY_STATE,
      stale: true,
      error: 'git timed out.'
    })

    await expect(catalogUpdateCandidate(HOST, catalogs, LOCK_ENTRY, false)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PluginCliError &&
        error.code === PLUGIN_INSTALL_FAILED_CODE &&
        error.message.includes('git timed out.')
    )
    expect(catalogs.installer.previewInstalledUpdate).not.toHaveBeenCalled()
  })

  it('throws a PluginCliError when refreshSource returns a stale state without an error message', async () => {
    const catalogs = makeCatalogs({
      ...COMMUNITY_STATE,
      stale: true,
      error: null
    })

    await expect(catalogUpdateCandidate(HOST, catalogs, LOCK_ENTRY, false)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PluginCliError &&
        error.code === PLUGIN_INSTALL_FAILED_CODE &&
        error.message.includes('Catalog refresh failed.')
    )
    expect(catalogs.installer.previewInstalledUpdate).not.toHaveBeenCalled()
  })
})
