import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslHostGate from '../../../wsl/host-lifecycle/wsl-host-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  MOVED_REPO_PATH,
  seedRecordedWslMove
} from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  runWslMovedRowPurgePass,
  type WslMovedRowPurgeStore
} from './wsl-move-moved-row-purge-pass'

const GUID = '0f0e0d0c-0b0a-0908-0706-050403020100'
const records: WslMoveOrchestratorRecord[] = []
let registeredGuid: string | null = GUID

vi.mock('../../../wsl/host-lifecycle/wsl-moved-row-purge-rollout', () => ({
  wslMovedRowPurgeOn: () => true
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslHostGate>()),
  isGatedOffWslHost: () => false
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [
    {
      id: 'wsl:Ubuntu',
      orcadDeployment: {
        kind: 'wsl',
        distro: 'Ubuntu',
        distroId: GUID,
        localPort: 1,
        remotePort: 2
      }
    }
  ]
}))
vi.mock('../../../wsl/discovery/wsl-distro-registry-id', () => ({
  readWslDistroRegistrations: async () =>
    registeredGuid === null ? null : [{ id: registeredGuid, distro: 'Ubuntu', version: 2 }]
}))
vi.mock('../orchestration/wsl-move-orchestrator-store', () => ({
  readWslMoveOrchestratorRecords: async () => records
}))
vi.mock('../../../ipc/repos/repos-changed-notification', () => ({ notifyReposChanged: vi.fn() }))

const platform = process.platform
const cleanups: (() => void)[] = []
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  records.splice(0)
  registeredGuid = GUID
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const localRow: Repo = {
  ...repo('repo-1', MOVED_REPO_PATH),
  orcadRetained: { migrationId: 'move-1', environmentId: 'wsl:Ubuntu' }
}

async function purge(): Promise<string[]> {
  const seeded = await seedRecordedWslMove()
  cleanups.push(seeded.cleanup)
  const store: WslMovedRowPurgeStore = {
    getRepos: () => [localRow],
    getFolderWorkspaces: () => [],
    getSettings: () => ({ telemetry: { installId: 'install' } }),
    // The host answered once, before its distro was replaced, and never since.
    getHostRepoCatalogSnapshots: () => ({
      'wsl:Ubuntu': {
        repos: [repo('repo-1', '/home/dev/repo-1')],
        reposAnswered: { runtimeId: 'orcad-1', distroId: GUID, at: '2026-11-01T00:00:00.000Z' }
      }
    }),
    purgeWslMovedRows: (refs) => refs.length,
    flushPendingOrThrowAsync: async () => {}
  }
  const refs = await runWslMovedRowPurgePass({
    userDataPath: seeded.userDataPath,
    store,
    flushTimeoutMs: 1_000,
    now: () => new Date('2026-12-01T00:00:00.000Z')
  })
  return refs.map((ref) => ref.id)
}

function settledRecord(): WslMoveOrchestratorRecord {
  return {
    distro: 'Ubuntu',
    state: { kind: 'done', migrationId: 'move-1' },
    acceptedDistro: { migrationId: 'move-1', distroGuid: GUID },
    attempts: 0,
    appVersion: '1',
    updatedAt: 0
  }
}

it("purges nothing while a distro's replacement is unsettled, however its saved catalog reads", async () => {
  records.push(settledRecord())
  expect(await purge()).toEqual(['repo-1'])

  records.splice(0, 1, { ...settledRecord(), state: { kind: 'distro-replaced' } })

  expect(await purge()).toEqual([])
})

it('purges nothing once the distro is registered under another GUID, or the registry is unreadable', async () => {
  records.push(settledRecord())
  registeredGuid = '1f0e0d0c-0b0a-0908-0706-050403020100'
  expect(await purge()).toEqual([])

  registeredGuid = null
  expect(await purge()).toEqual([])
})
