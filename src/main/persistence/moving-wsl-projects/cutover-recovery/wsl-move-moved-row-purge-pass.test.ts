import { writeFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslHostGate from '../../../wsl/host-lifecycle/wsl-host-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  MOVED_REPO_PATH,
  seedRecordedWslMove
} from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { wslMoveOrchestratorStorePath } from '../orchestration/wsl-move-orchestrator-store'
import {
  runWslMovedRowPurgePass,
  type WslMovedRowPurgeStore
} from './wsl-move-moved-row-purge-pass'

const GUID = '0f0e0d0c-0b0a-0908-0706-050403020100'
const OTHER_GUID = '1f0e0d0c-0b0a-0908-0706-050403020100'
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
vi.mock('../../../ipc/repos/repos-changed-notification', () => ({ notifyReposChanged: vi.fn() }))

const platform = process.platform
const cleanups: (() => void)[] = []
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  registeredGuid = GUID
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const localRow: Repo = {
  ...repo('repo-1', MOVED_REPO_PATH),
  orcadRetained: { migrationId: 'move-1', environmentId: 'wsl:Ubuntu' }
}

function record(state: WslMoveOrchestratorRecord['state']): WslMoveOrchestratorRecord {
  return {
    distro: 'Ubuntu',
    state,
    attempts: 0,
    appVersion: '1',
    updatedAt: 0
  }
}
const sidecar = (state: WslMoveOrchestratorRecord['state']) =>
  JSON.stringify({ version: 1, distros: { ubuntu: record(state) } })
const SETTLED = sidecar({ kind: 'done', migrationId: 'move-1' })

async function purge(sidecarText: string): Promise<string[]> {
  const seeded = await seedRecordedWslMove(undefined, {}, GUID)
  cleanups.push(seeded.cleanup)
  writeFileSync(wslMoveOrchestratorStorePath(seeded.userDataPath), sidecarText)
  const store: WslMovedRowPurgeStore = {
    getRepos: () => [localRow],
    getFolderWorkspaces: () => [],
    getSettings: () => ({ telemetry: { installId: 'install' } }),
    // The host answered once, on the GUID it had then, and never since.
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

it("purges nothing while a distro's replacement is unsettled, however its saved catalog reads", async () => {
  expect(await purge(SETTLED)).toEqual(['repo-1'])

  expect(await purge(sidecar({ kind: 'distro-replaced' }))).toEqual([])
})

it('purges nothing once the distro is registered under another GUID the orchestrator has not seen', async () => {
  registeredGuid = OTHER_GUID
  expect(await purge(SETTLED)).toEqual([])

  registeredGuid = null
  expect(await purge(SETTLED)).toEqual([])
})

it('purges nothing while the orchestrator state is unparseable', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  expect(await purge('{')).toEqual([])
  expect(
    await purge(
      JSON.stringify({
        version: 1,
        distros: {
          ubuntu: record({ kind: 'done', migrationId: 'move-1' }),
          debian: { distro: 'Debian' }
        }
      })
    )
  ).toEqual([])
})
