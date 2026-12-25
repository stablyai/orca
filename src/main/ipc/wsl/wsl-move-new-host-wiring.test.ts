// Move to host only read a host that was already connected, so a running distro (restored
// or fresh) read as "Couldn't reach" until the user pressed Connect by hand.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  repo,
  wslMoverPaths
} from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import * as core from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import {
  setWslMoveReloadableWindows,
  type WslMoveReloadableWindow
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { wslMoveJournalKey } from '../../../shared/wsl-move/wsl-move-cutover'
import { listWslMoveCutoverChain } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { resetWslMoveDesktopRewriteStoresForTests } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-desktop-rewrite-stores'
import {
  planWslMove,
  type WslMoveHostHolding
} from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-delta-plan'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import type { WslHostConnectRequest } from '../../wsl/host-lifecycle/wsl-host-connect-request'
import {
  ENVIRONMENT_ID,
  NEW_GUID,
  NEW_KEY,
  OLD_GUID,
  OLD_KEY,
  replacedDistroConnectRig,
  seedOldDistroHost
} from '../../wsl/host-lifecycle/wsl-host-replaced-distro.test-support'
import type { WslMoveOrchestratorRecord } from '../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { HostRepoCatalogSnapshot } from '#shared/execution-host/host-repo-catalog-snapshot'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store-operations'
import { recordHostRepoCatalogAnswer } from '../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import type { WslMovedProject } from '../../../shared/wsl-move/wsl-moved-project'
import { wslMoveOrchestratorStorePath } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-store'
import {
  filterRemovedWslMovedProjects,
  releaseWslMovesForNewHostNow,
  withoutRemovedWslMovedProjects
} from './wsl-move-new-host-wiring'

const wiring = vi.hoisted((): { service: unknown; foldersAsked: unknown[][] } => ({
  service: null,
  foldersAsked: []
}))
// The new distro has every folder it is asked about; the exec itself is covered on its own.
vi.mock('./wsl-move-new-host-folders', () => ({
  readWslFoldersPresent: async (environmentId: string, distro: string, paths: string[]) => {
    wiring.foldersAsked.push([environmentId, distro, paths])
    return new Set(paths)
  }
}))
// The worker-backed store runs its operations in-process, on the test's profile.
vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store',
  async () => {
    const ops =
      await import('../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations')
    return {
      findWslHostDeployment: async (...args: Parameters<typeof ops.findWslHostDeployment>) =>
        ops.findWslHostDeployment(...args),
      refreshWslHostPairing: async (...args: Parameters<typeof ops.refreshWslHostPairing>) =>
        ops.refreshWslHostPairing(...args),
      setWslHostDistroId: async (...args: Parameters<typeof ops.setWslHostDistroId>) =>
        ops.setWslHostDistroId(...args),
      setWslHostPendingStop: async (...args: Parameters<typeof ops.setWslHostPendingStop>) =>
        ops.setWslHostPendingStop(...args)
    }
  }
)
// Add's SSH-conflict check lists the saved servers from the same in-process store.
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', async (actual) => {
  const ops =
    await import('../../../shared/remote-runtime/host-store/runtime-environment-store-operations')
  return {
    ...(await actual<object>()),
    listEnvironments: async (...args: Parameters<typeof ops.listEnvironments>) =>
      ops.listEnvironments(...args)
  }
})
// A fresh read says the distro is stopped, so the Move never waits for a host that won't come.
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (actual) => ({
  ...(await actual<object>()),
  readWslDistroRunningState: async () => 'stopped'
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => wiring.service
}))
vi.mock('../../wsl/discovery/wsl-distro-registry-id', async (actual) => ({
  ...(await actual<object>()),
  readWslDistroRegistrations: async () => [
    { id: 'c0ffee00-1234-4abc-9def-0123456789ab', distro: 'Ubuntu', version: 2 }
  ]
}))
/** The orchestrator's driver, which reads the host only once something connected it. */
function driverReading(
  connectHost: (
    distro: string
  ) => Promise<{ environmentId: string; readHolding: () => Promise<WslMoveHostHolding> } | null>
): () => WslMoveDriverDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the release reads only connectHost.
  return () => ({ connectHost }) as unknown as WslMoveDriverDeps
}

const row = repo('repo-1', wslMoverPaths('source').at('/home/dev/repo-1'))
let session = getDefaultWorkspaceSession()
let catalogs: Record<string, HostRepoCatalogSnapshot> = {}
const store: Parameters<typeof releaseWslMovesForNewHostNow>[0] = {
  getWorkspaceSession: () => session,
  getRepos: () => [row],
  getFolderWorkspaces: () => [],
  listAutomations: () => [],
  updateAutomations: () => [],
  advanceAutomationNextRuns: () => 0,
  flushPendingOrThrowAsync: async () => {},
  getHostRepoCatalogSnapshots: () => catalogs,
  setHostRepoCatalogSnapshot: (id, snapshot) => {
    const { [id]: _previous, ...others } = catalogs
    catalogs = snapshot ? { ...others, [id]: snapshot } : others
  }
}

describe('Move to host on a replaced distro that runs but is not connected', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-move-new-host-'))
    seedOldDistroHost(userDataPath)
    seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('m0', 'retained'))
  })
  afterEach(async () => {
    setWslMoveReloadableWindows(() => [])
    wiring.service = null
    wiring.foldersAsked = []
    catalogs = {}
    session = getDefaultWorkspaceSession()
    resetWslMoveDesktopRewriteStoresForTests()
    await removeTempDirs([userDataPath])
  })

  const chain = () =>
    listWslMoveCutoverChain(userDataPath, wslMoveJournalKey('Ubuntu')).map((m) => m.migrationId)

  /** The real user Connect behind the host service; the driver reads only a connected host. */
  function moveToHost(server: 'fresh' | 'restored', holding: WslMoveHostHolding) {
    const rig = replacedDistroConnectRig(userDataPath, { registry: NEW_GUID, server })
    wiring.service = {
      connect: (_environmentId: string, request: WslHostConnectRequest) => rig.connect(request)
    }
    const driverDeps = driverReading(async (distro) =>
      rig.manager.get(distro)
        ? { environmentId: ENVIRONMENT_ID, readHolding: async () => holding }
        : null
    )
    return {
      rig,
      result: releaseWslMovesForNewHostNow(store, userDataPath, 'Ubuntu', driverDeps)
    }
  }

  it('connects a restored backup on its own pairing and accepts what it holds', async () => {
    const holding = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
    const { rig, result } = moveToHost('restored', holding)
    await expect(result).resolves.toEqual({ kind: 'held', distroGuid: NEW_GUID, left: [] })
    expect(rig.deploys).toHaveLength(1)
    expect(chain()).toEqual(['m0'])
    expect(core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)).toMatchObject({
      distroId: NEW_GUID,
      pairingPublicKeyB64: OLD_KEY
    })
  })

  it.each(['edited diff', 'competing draft', 'failed save', 'overwritten draft'])(
    'keeps the move journal and both windows editable after a secondary %s',
    async (problem) => {
      const draft = {
        worktreeId: 'w',
        fileKey: 'editor::local:a.md',
        path: 'a.md',
        inSession: true
      }
      if (problem !== 'overwritten draft') {
        session.openFilesByWorktree = {
          w: [
            {
              filePath: 'a.md',
              relativePath: 'a.md',
              worktreeId: 'w',
              language: 'markdown',
              dirtyDraftContent: 'first'
            }
          ]
        }
      }
      const locked = new Set<string>()
      let reloadStarted = false
      function windowFor(name: string): WslMoveReloadableWindow {
        return {
          isDestroyed: () => false,
          lockAndSave: async () => {
            locked.add(name)
            if (name === 'main') {
              return { saved: true, unsavedFiles: problem === 'competing draft' ? [draft] : [] }
            }
            return problem === 'failed save'
              ? { saved: false, unsavedFiles: [] }
              : { saved: true, unsavedFiles: [{ ...draft, inSession: problem !== 'edited diff' }] }
          },
          unsavedFiles: async () => [],
          unlock: () => locked.delete(name),
          allowUnload: () => {
            reloadStarted = true
            return () => {}
          },
          onLoadedOrGone: (done) => {
            queueMicrotask(done)
            return () => {}
          },
          reload: () => {}
        }
      }
      const windows = [windowFor('main'), windowFor('secondary')]
      setWslMoveReloadableWindows(() => windows)
      const holding = { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] }
      await expect(moveToHost('fresh', holding).result).resolves.toEqual({
        kind: 'failed',
        detail: 'window_not_saved'
      })
      expect(chain()).toEqual(['m0'])
      expect(locked.size).toBe(0)
      expect(reloadStarted).toBe(false)
    }
  )

  it('deploys and pairs a fresh distro’s new server, then frees the projects to move again', async () => {
    const holding = { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] }
    const { rig, result } = moveToHost('fresh', holding)
    await expect(result).resolves.toEqual({
      kind: 'released',
      automations: [],
      distroGuid: NEW_GUID,
      remaining: null,
      left: []
    })
    // Asked of the running distro through its host, by the Linux path the move journaled.
    expect(wiring.foldersAsked).toEqual([[ENVIRONMENT_ID, 'Ubuntu', ['/home/dev/repo-1']]])
    expect(rig.deploys.map((options) => options.pairedOffer?.publicKeyB64 ?? null)).toEqual([
      OLD_KEY,
      null
    ])
    expect(core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)).toMatchObject({
      distroId: NEW_GUID,
      pairingPublicKeyB64: NEW_KEY
    })
    expect(chain()).toEqual([])
    const state = {
      repos: [row],
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: { tabsByWorktree: {} }
    }
    expect(planWslMove(userDataPath, state, 'Ubuntu', holding)).toMatchObject({
      outcome: 'ready',
      plan: { repoIds: ['repo-1'] }
    })
  })

  /** The host answers the window, through the saved environment as the window's call resolves it. */
  function hostAnswers(method: 'repo.list' | 'folderWorkspace.list', id: string) {
    const environment = listEnvironments(userDataPath).find((entry) => entry.id === ENVIRONMENT_ID)!
    const result =
      method === 'repo.list'
        ? { repos: [{ id, path: `/home/dev/${id}`, displayName: id }] }
        : { folderWorkspaces: [{ id, folderPath: `/srv/${id}` }] }
    recordHostRepoCatalogAnswer(store, environment, method, {
      id: '1',
      ok: true,
      result,
      _meta: { runtimeId: 'host' }
    })
  }

  // STA-31146: with the host stopped before its next answer, the saved list is all that names them.
  it('keeps only what the accepted distro itself answered', async () => {
    const holding = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
    hostAnswers('repo.list', 'old-distro-project')
    hostAnswers('folderWorkspace.list', 'old-distro-folder')
    const rig = replacedDistroConnectRig(userDataPath, { registry: NEW_GUID, server: 'restored' })
    await rig.connect({ acceptReplacedDistro: true })
    hostAnswers('repo.list', 'host-only-project')

    await expect(moveToHost('restored', holding).result).resolves.toMatchObject({ kind: 'held' })

    expect(catalogs[ENVIRONMENT_ID]?.repos.map(({ id }) => id)).toEqual(['host-only-project'])
    expect(catalogs[ENVIRONMENT_ID]?.folderWorkspaces).toBeUndefined()

    hostAnswers('folderWorkspace.list', 'host-only-folder')
    await moveToHost('restored', holding).result
    expect(catalogs[ENVIRONMENT_ID]?.repos.map(({ id }) => id)).toEqual(['host-only-project'])
    expect(catalogs[ENVIRONMENT_ID]?.folderWorkspaces?.map(({ id }) => id)).toEqual([
      'host-only-folder'
    ])

    const stale = { runtimeId: 'host', distroId: OLD_GUID, at: '2026-12-01T00:00:00.000Z' }
    catalogs = { [ENVIRONMENT_ID]: { repos: [], reposAnswered: stale } }
    await moveToHost('restored', holding).result
    expect(catalogs).toEqual({})
  })

  it('never boots a stopped distro: the Move reads it unreachable', async () => {
    const holding = { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] }
    const rig = replacedDistroConnectRig(userDataPath, { registry: NEW_GUID, server: 'fresh' })
    rig.running.mockResolvedValue(false)
    wiring.service = {
      connect: (_id: string, request: WslHostConnectRequest) => rig.connect(request)
    }
    const driverDeps = driverReading(async () => ({
      environmentId: ENVIRONMENT_ID,
      readHolding: async () => holding
    }))
    await expect(
      releaseWslMovesForNewHostNow(store, userDataPath, 'Ubuntu', driverDeps)
    ).resolves.toEqual({ kind: 'unreachable' })
    expect(rig.deploys).toEqual([])
    expect(chain()).toEqual(['m0'])
  })
})

describe('the moved list without the projects the user removed', () => {
  const moved = (id: string, distro: string): WslMovedProject => ({
    kind: 'repo',
    id,
    displayName: id,
    path: `\\\\wsl.localhost\\${distro}\\home\\dev\\${id}`,
    distro
  })
  const removedIn = (distro: string, id: string): WslMoveOrchestratorRecord => ({
    distro,
    state: { kind: 'done', migrationId: 'm0' },
    attempts: 0,
    appVersion: '1.0.0',
    updatedAt: 0,
    newDistroProjects: {
      projects: [
        { kind: 'repo', id, name: id, path: `/home/dev/${id}`, folder: 'missing', removed: true }
      ]
    }
  })

  it('drops only a removed project of the same distro, matching the name case-insensitively', () => {
    const list = [moved('repo-1', 'Ubuntu'), moved('repo-2', 'Ubuntu'), moved('repo-1', 'Debian')]
    expect(filterRemovedWslMovedProjects(list, [removedIn('ubuntu', 'repo-1')])).toEqual([
      moved('repo-2', 'Ubuntu'),
      moved('repo-1', 'Debian')
    ])
  })

  it('reads the saved records at startup, before the orchestrator exists', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-moved-filter-'))
    try {
      writeFileSync(
        wslMoveOrchestratorStorePath(userDataPath),
        JSON.stringify({ version: 1, distros: { ubuntu: removedIn('Ubuntu', 'repo-1') } })
      )
      await expect(
        withoutRemovedWslMovedProjects([moved('repo-1', 'Ubuntu')], userDataPath)
      ).resolves.toEqual([])
    } finally {
      await removeTempDirs([userDataPath])
    }
  })
})
