// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { PersistedTrustedOrcaHooks } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { createTestStore } from '../../testing/app-store-test-fixture'
import type * as CatalogMerge from '../../repos/repo-catalog-merge'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

const live = vi.hoisted((): { repos: Repo[] } => ({ repos: [] }))

vi.mock('../../repos/repo-catalog-merge', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogMerge>()),
  fetchRepoCatalogForTarget: async (_target: unknown, reposAtRequest: readonly Repo[]) => ({
    repos: live.repos,
    projectHostSetupCompatibility: { projects: [], setups: [] },
    hostId: 'local',
    reposAtRequest
  })
}))

function repo(id: string): Repo {
  return {
    id,
    path: `/code/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    connectionId: null,
    executionHostId: 'local'
  }
}

const trust: PersistedTrustedOrcaHooks = {
  'local-repo': { setup: { contentHash: 'local-hash', approvedAt: 1 } },
  'server-repo': { all: { approvedAt: 2 } }
}

describe('orca.yaml hook trust for a project on a host that has not answered', () => {
  const uiSet = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    uiSet.mockClear()
    vi.stubGlobal('api', {
      ...window.api,
      ui: { ...window.api?.ui, set: uiSet },
      // No servers are paired, and the list answered.
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        list: vi.fn().mockResolvedValue([])
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // ui:stateChanged re-runs this while only local repos are listed.
  it('keeps it through a sync hydration and the next trust write', () => {
    const store = createUIStore()
    store.setState({ repos: [repo('local-repo')] })
    store.getState().hydratePersistedUI(makePersistedUI({ trustedOrcaHooks: trust }), 'sync')
    expect(store.getState().trustedOrcaHooks['server-repo']).toEqual(trust['server-repo'])

    store.getState().markOrcaHookScriptConfirmed('local-repo', 'setup', 'new-hash')
    const written = uiSet.mock.calls.at(-1)?.[0]?.trustedOrcaHooks
    expect(written?.['server-repo']).toEqual(trust['server-repo'])
    expect(written?.['local-repo']?.setup?.contentHash).toBe('new-hash')
  })

  it('drops it once every host has answered without that project', async () => {
    const store = createTestStore()
    live.repos = [repo('local-repo')]
    store.setState({ repos: [repo('local-repo')], trustedOrcaHooks: trust })
    await store.getState().fetchReposForAllHosts()
    expect(Object.keys(store.getState().trustedOrcaHooks)).toEqual(['local-repo'])
    // Main keeps the map ui:stateChanged re-broadcasts, so it must lose the entry too.
    expect(uiSet).toHaveBeenCalledWith({ trustedOrcaHooks: { 'local-repo': trust['local-repo'] } })
  })

  it('keeps it when the server list could not be read', async () => {
    vi.stubGlobal('api', {
      ...window.api,
      runtimeEnvironments: {
        ...window.api.runtimeEnvironments,
        list: vi.fn().mockRejectedValue(new Error('main is busy'))
      }
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = createTestStore()
    live.repos = [repo('local-repo')]
    store.setState({ repos: [repo('local-repo')], trustedOrcaHooks: trust })
    await store.getState().fetchReposForAllHosts()
    expect(store.getState().trustedOrcaHooks).toEqual(trust)
    expect(uiSet).not.toHaveBeenCalledWith(
      expect.objectContaining({ trustedOrcaHooks: expect.anything() })
    )
  })

  it('leaves main alone when every listed project keeps its trust', async () => {
    const store = createTestStore()
    live.repos = [repo('local-repo'), repo('server-repo')]
    store.setState({ repos: live.repos, trustedOrcaHooks: trust })
    await store.getState().fetchReposForAllHosts()
    expect(uiSet).not.toHaveBeenCalledWith(
      expect.objectContaining({ trustedOrcaHooks: expect.anything() })
    )
  })
})
