import { expect, it } from 'vitest'
import type { HostRepoCatalogSnapshot } from '../../shared/execution-host/host-repo-catalog-snapshot'
import {
  listHostRepoCatalogSeeds,
  listHostRepoCatalogSnapshots,
  recordHostRepoCatalogAnswer,
  type HostRepoCatalogSnapshotStore
} from './host-repo-catalog-snapshot-recorder'

it('keeps a paired server’s last project list for the next offline start', () => {
  const saved: Record<string, HostRepoCatalogSnapshot> = {}
  const store: HostRepoCatalogSnapshotStore = {
    getHostRepoCatalogSnapshots: () => saved,
    setHostRepoCatalogSnapshot: (environmentId, snapshot) => {
      if (snapshot) {
        saved[environmentId] = snapshot
      }
    }
  }
  const paired = { id: 'env-1' }
  const answer = (method: string, result: unknown) =>
    recordHostRepoCatalogAnswer(store, paired, method, {
      id: '1',
      ok: true,
      result,
      _meta: { runtimeId: 'runtime-1' }
    })
  const repo = (id: string) => ({ id, path: `/srv/${id}`, displayName: id })

  answer('repo.list', { repos: [repo('kept'), repo('removed')] })
  answer('repo.list', { repos: [repo('kept')] })
  answer('folderWorkspace.list', { folderWorkspaces: [] })

  const seed = listHostRepoCatalogSeeds(store, [paired])['env-1']
  expect(seed?.repos.map(({ id }) => id)).toEqual(['kept'])
  expect(seed?.openWorkspacesOnly).toBe(true)
  // The WSL move cleanup must not read a paired server as a WSL host.
  expect(listHostRepoCatalogSnapshots(store, [paired])).toEqual({})
})
