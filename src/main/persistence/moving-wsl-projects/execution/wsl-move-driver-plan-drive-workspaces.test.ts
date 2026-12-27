import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { prepareWslMove } from './wsl-move-driver-plan'

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => true
}))
vi.mock('../quiescence/wsl-move-preflight', () => ({
  wslMoveHostReadiness: () => 'ready'
}))
vi.mock('../manifest-scope/wsl-move-manifest-budget', () => ({
  assertWslMoveManifestFits: () => {}
}))

const repo = (id: string): Repo => ({
  id,
  path: `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0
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
