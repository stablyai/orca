import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  movedUnderOldGuid,
  NEW_GUID
} from '../orchestration/wsl-move-orchestrator-new-host.test-support'
import { withWslMoveLeftOnSource } from './wsl-move-driver-left-on-source'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { prepareWslMove } from './wsl-move-driver-plan'
import { previewWslMove } from './wsl-move-driver-preview'

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => true
}))
vi.mock('../quiescence/wsl-move-preflight', () => ({
  wslMoveHostReadiness: () => 'ready'
}))
vi.mock('../manifest-scope/wsl-move-manifest-budget', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertWslMoveManifestFits: () => {},
  wslMovePauseGrowthBytes: () => 0
}))

const repo = (id: string): Repo => ({
  id,
  path: `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0
})

it('leaves a project here whose folder a copied distro lacks, and moves the others', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-plan-copy-'))
  onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }))
  seedWslMoveCutover(userDataPath, movedUnderOldGuid('m0', ['moved']))
  const holding = { folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
  const deps = {
    userDataPath,
    checkDistro: async () => 'present',
    connectHost: async () => ({
      environmentId: 'wsl:Ubuntu',
      name: 'Ubuntu',
      distroGuid: NEW_GUID,
      capabilities: [],
      readHolding: async () => ({ ...holding, repoIds: ['moved'] })
    }),
    readCatalog: () => ({
      repos: [repo('moved'), repo('old'), repo('newer')],
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: {}
    }),
    foldersPresent: async (_environmentId: string, _distro: string, paths: readonly string[]) =>
      new Set(paths.filter((path) => path === '/home/dev/old')),
    exportManifest: () => ({
      manifest: {},
      blockers: [],
      inFlightAutomationRunIds: [],
      workspaceIds: [],
      workspaceKeys: [],
      worktrees: [],
      automationsToReenable: [],
      mappedDriveLetters: []
    }),
    refreshTerminals: async () => true,
    gateInputs: async () => ({
      panes: [],
      chats: [],
      runningAutomationRunIds: [],
      activeDispatchIds: []
    })
  }
  const prepared = await prepareWslMove(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads only these.
    deps as unknown as WslMoveDriverDeps,
    { distro: 'Ubuntu' },
    'move-1',
    new Date(0)
  )
  expect(prepared).toMatchObject({
    plan: {
      repoIds: ['old'],
      refused: [{ kind: 'repo', id: 'newer', reason: 'folder-not-in-distro' }]
    }
  })
})

// Dropped here, its bridge project would go offline although no move takes it.
it.each([
  [['held'], { outcome: 'refused', code: 'wsl_move_nothing_new' }],
  [['held', 'new'], { outcome: 'moved' }]
])('says that the host already holds a project of %j', async (ids, expected) => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-plan-held-'))
  onTestFinished(() => rmSync(userDataPath, { recursive: true, force: true }))
  const deps = {
    userDataPath,
    checkDistro: async () => 'present',
    connectHost: async () => ({
      environmentId: 'wsl:Ubuntu',
      name: 'Ubuntu',
      capabilities: [],
      readHolding: async () => ({
        repoIds: ['held'],
        folderWorkspaceIds: [],
        highestGeneration: 1,
        repos: [{ id: 'held', path: '/home/dev/held' }]
      })
    }),
    readCatalog: () => ({
      repos: ids.map(repo),
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: {}
    }),
    exportManifest: () => ({
      manifest: {},
      blockers: [],
      inFlightAutomationRunIds: [],
      workspaceIds: [],
      workspaceKeys: [],
      worktrees: [],
      automationsToReenable: [],
      mappedDriveLetters: []
    }),
    refreshTerminals: async () => true,
    gateInputs: async () => ({
      panes: [],
      chats: [],
      runningAutomationRunIds: [],
      activeDispatchIds: []
    })
  }
  const prepared = await prepareWslMove(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads only these.
    deps as unknown as WslMoveDriverDeps,
    { distro: 'Ubuntu' },
    'move-1',
    new Date(0)
  )
  const result =
    'outcome' in prepared
      ? prepared
      : withWslMoveLeftOnSource(
          {
            outcome: 'moved',
            migrationId: 'move-1',
            phase: 'destination-committed',
            reloadRequired: true
          },
          prepared
        )
  expect(result).toMatchObject({ ...expected, heldByHost: [{ kind: 'repo', id: 'held' }] })
})

it('still moves the Windows-drive workspaces of the other projects when it leaves one out', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-plan-drives-'))
  onTestFinished(() => {
    vi.restoreAllMocks()
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const deps = {
    userDataPath,
    checkDistro: async () => 'present',
    connectHost: async () => ({
      environmentId: 'wsl:Ubuntu',
      name: 'Ubuntu',
      capabilities: [],
      readHolding: async () => ({
        repoIds: [],
        folderWorkspaceIds: [],
        highestGeneration: 0,
        repos: []
      })
    }),
    readCatalog: () => ({
      repos: [repo('app'), repo('blocked')],
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: {}
    }),
    crossProjectRows: () => ({ automations: [], runs: [], lineage: [] }),
    driveWorkspaces: {
      savedWorktreeIds: () => ['app::C:\\trees\\app', 'blocked::C:\\trees\\blocked'],
      guestWorktrees: async (_distro: string, linuxPath: string) => ({
        worktrees: [{ path: linuxPath.replace('/home/dev/', '/mnt/c/trees/'), exists: true }],
        mounts: new Map([['C', '/mnt/c']])
      }),
      windowsFolderExists: async () => true
    },
    exportManifest: ({ repoIds }: { repoIds: readonly string[] }) => ({
      manifest: {},
      blockers: repoIds.includes('blocked') ? ['blocked'] : [],
      inFlightAutomationRunIds: [],
      workspaceIds: [],
      workspaceKeys: [],
      worktrees: [],
      automationsToReenable: [],
      mappedDriveLetters: []
    }),
    refreshTerminals: async () => true,
    gateInputs: async () => ({
      panes: [],
      chats: [],
      runningAutomationRunIds: [],
      activeDispatchIds: []
    })
  }
  const prepared = await prepareWslMove(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads only these.
    deps as unknown as WslMoveDriverDeps,
    { distro: 'Ubuntu' },
    'move-1',
    new Date(0)
  )
  expect(prepared).toMatchObject({
    plan: { repoIds: ['app'], driveFolders: [{ folder: 'C:\\trees\\app' }] }
  })
})

it("retries Orca's own preview once when the host drops it after an earlier move was reset", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-plan-retry-'))
  onTestFinished(() => {
    vi.restoreAllMocks()
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const earlier = movedUnderOldGuid('m0', ['new'])
  seedWslMoveCutover(userDataPath, { ...earlier, phase: 'blobs-transferred', rewrittenStores: [] })
  const { migrationId, manifestSha256 } = earlier
  const catalog = {
    readState: vi.fn(async () => ({ state: 'staged', migrationId, manifestSha256, stagedAt: '' })),
    abort: vi.fn(async () => ({ state: 'absent', migrationId, manifestSha256, aborted: true }))
  }
  const readHolding = vi
    .fn()
    .mockRejectedValueOnce(new RemoteRuntimeClientError('remote_runtime_unavailable', 'closed'))
    .mockResolvedValue({ repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] })
  const deps = {
    userDataPath,
    newMigrationId: () => 'move-1',
    now: () => new Date(0),
    checkDistro: async () => 'present',
    connectHost: async () => ({
      environmentId: 'wsl:Ubuntu',
      name: 'Ubuntu',
      capabilities: [],
      catalog,
      readHolding
    }),
    readCatalog: () => ({
      repos: [repo('new')],
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: {}
    }),
    exportManifest: () => ({
      manifest: { payload: {} },
      blockers: [],
      inFlightAutomationRunIds: [],
      workspaceIds: [],
      workspaceKeys: [],
      worktrees: [],
      automationsToReenable: [],
      mappedDriveLetters: [],
      chatCount: 0
    }),
    refreshTerminals: async () => true,
    gateInputs: async () => ({
      panes: [],
      chats: [],
      runningAutomationRunIds: [],
      activeDispatchIds: []
    }),
    quiesce: { wait: async () => {} }
  }
  const preview = await previewWslMove(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preview reads only these.
    deps as unknown as WslMoveDriverDeps,
    { distro: 'Ubuntu' },
    { settleInterrupted: 'finish-at-restart' }
  )
  expect(preview).toMatchObject({ outcome: 'ready', repoIds: ['new'] })
  expect(catalog.abort).toHaveBeenCalledTimes(1)
  expect(listWslMoveCutovers(userDataPath)).toEqual([])
})
