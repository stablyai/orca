// R38 QA: Move to host only read a host that was already connected, so a running distro (restored
// or fresh) read as "Couldn't reach" until the user pressed Connect by hand.
import { mkdtempSync } from 'node:fs'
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
  OLD_KEY,
  replacedDistroConnectRig,
  seedOldDistroHost
} from '../../wsl/host-lifecycle/wsl-host-replaced-distro.test-support'
import { releaseWslMovesForNewHostNow } from './wsl-move-new-host-wiring'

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
vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => wiring.service
}))
vi.mock('../../wsl/discovery/wsl-distro-registry-id', async (actual) => ({
  ...(await actual<object>()),
  readWslDistroRegistrations: async () => [
    { id: 'c0ffee00-1234-4abc-9def-0123456789ab', distro: 'Ubuntu', version: 2 }
  ]
}))
vi.mock('../../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold', () => ({
  holdWslMoveWindowWrites: () => {},
  reloadWslMoveWindowWithWritesHeld: (onReloaded: () => void) => onReloaded()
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
const store: Parameters<typeof releaseWslMovesForNewHostNow>[0] = {
  getRepos: () => [row],
  getFolderWorkspaces: () => [],
  listAutomations: () => [],
  updateAutomations: () => [],
  advanceAutomationNextRuns: () => 0,
  flushPendingOrThrowAsync: async () => {}
}

describe('Move to host on a replaced distro that runs but is not connected', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-move-new-host-'))
    seedOldDistroHost(userDataPath)
    seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('m0', 'retained'))
  })
  afterEach(async () => {
    wiring.service = null
    wiring.foldersAsked = []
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
    const holding = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1 }
    const { rig, result } = moveToHost('restored', holding)
    await expect(result).resolves.toEqual({ kind: 'held', distroGuid: NEW_GUID, notFound: [] })
    expect(rig.deploys).toHaveLength(1)
    expect(chain()).toEqual(['m0'])
    expect(core.findWslHostDeployment(userDataPath, ENVIRONMENT_ID)).toMatchObject({
      distroId: NEW_GUID,
      pairingPublicKeyB64: OLD_KEY
    })
  })

  it('deploys and pairs a fresh distro’s new server, then frees the projects to move again', async () => {
    const holding = { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0 }
    const { rig, result } = moveToHost('fresh', holding)
    await expect(result).resolves.toEqual({
      kind: 'released',
      distroGuid: NEW_GUID,
      remaining: null,
      notFound: []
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
    const state = { repos: [row], folderWorkspaces: [], projectGroups: [] }
    expect(planWslMove(userDataPath, state, 'Ubuntu', holding)).toMatchObject({
      outcome: 'ready',
      plan: { repoIds: ['repo-1'] }
    })
  })

  it('never boots a stopped distro: the Move reads it unreachable', async () => {
    const holding = { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0 }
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
