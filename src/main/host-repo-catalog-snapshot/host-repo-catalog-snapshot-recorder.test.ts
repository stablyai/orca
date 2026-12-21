import { expect, it } from 'vitest'
import type { HostRepoCatalogSnapshot } from '../../shared/execution-host/host-repo-catalog-snapshot'
import {
  forgetHostRepoCatalogRepo,
  recordHostRepoCatalogAnswer
} from './host-repo-catalog-snapshot-recorder'

const wslHost = {
  id: 'wsl:Ubuntu',
  orcadDeployment: {
    kind: 'wsl' as const,
    distro: 'Ubuntu',
    distroId: '0f0e0d0c-0b0a-0908-0706-050403020100',
    localPort: 1,
    remotePort: 2
  }
}
const repoRow = { id: 'repo-1', path: '/home/dev/repo-1', displayName: 'repo-1' }
const folderRow = { id: 'folder-1', folderPath: '/srv/notes', name: 'notes' }

function snapshotStore() {
  const saved: Record<string, HostRepoCatalogSnapshot> = {}
  return {
    saved,
    getHostRepoCatalogSnapshots: () => saved,
    setHostRepoCatalogSnapshot: (id: string, snapshot: HostRepoCatalogSnapshot | null) => {
      if (snapshot) {
        saved[id] = snapshot
      } else {
        delete saved[id]
      }
    }
  }
}

it("keeps a WSL host's folder workspaces beside its projects through either answer", () => {
  const store = snapshotStore()
  const answer = (method: string, result: unknown) =>
    recordHostRepoCatalogAnswer(store, wslHost, method, {
      ok: true,
      result,
      id: '1',
      _meta: { runtimeId: 'host' }
    })

  answer('folderWorkspace.list', { folderWorkspaces: [folderRow] })
  expect(store.saved[wslHost.id]).toBeUndefined()

  answer('repo.list', { repos: [repoRow] })
  answer('folderWorkspace.list', { folderWorkspaces: [folderRow] })
  answer('repo.list', { repos: [repoRow] })
  forgetHostRepoCatalogRepo(store, wslHost.id, 'other')

  expect(store.saved[wslHost.id]?.folderWorkspaces).toEqual([
    { id: 'folder-1', folderPath: '/srv/notes' }
  ])
})

it('stamps each saved list with the answering runtime and the distro registration then', () => {
  const store = snapshotStore()
  const at = new Date('2026-12-01T00:00:00.000Z')
  const answer = (method: string, result: unknown) =>
    recordHostRepoCatalogAnswer(
      store,
      wslHost,
      method,
      { ok: true, result, id: '1', _meta: { runtimeId: 'host' } },
      () => at
    )

  answer('repo.list', { repos: [repoRow] })
  answer('folderWorkspace.list', { folderWorkspaces: [folderRow] })

  const stamp = {
    runtimeId: 'host',
    distroId: wslHost.orcadDeployment.distroId,
    at: at.toISOString()
  }
  expect(store.saved[wslHost.id]?.reposAnswered).toEqual(stamp)
  expect(store.saved[wslHost.id]?.folderWorkspacesAnswered).toEqual(stamp)
})
