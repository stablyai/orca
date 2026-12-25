import { describe, expect, it, vi } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import type { WslMovePrepared } from './wsl-move-driver-plan'

vi.mock('../../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsAcceptNewWork: () => true
}))
vi.mock('../quiescence/wsl-move-preflight', () => ({
  wslMoveHostReadiness: () => 'ready'
}))
vi.mock('../manifest-scope/wsl-move-manifest-budget', () => ({
  assertWslMoveManifestFits: () => {}
}))
vi.mock('./wsl-move-driver-source-drives', () => ({
  readWslMoveSourceDrives: async () => ({ mappedDrives: [] }),
  journaledWslMoveDrives: () => [],
  wslMoveStartDriveRefusal: () => null,
  wslMoveStartDroppedProjects: () => []
}))
vi.mock('../manifest-scope/wsl-move-delta-plan', () => ({
  planWslMove: () => ({
    outcome: 'planned',
    plan: {
      distro: 'Ubuntu',
      journalKey: wslMoveJournalKey('Ubuntu'),
      generation: 1,
      repoIds: ['repo-1'],
      folderWorkspaceIds: [],
      changed: [],
      removed: [],
      heldByHost: [],
      refused: []
    }
  })
}))

const { prepareWslMove } = await import('./wsl-move-driver-plan')

/** A relaunched desktop: main records the restored pane's daemon session only after the census. */
function relaunchedDeps(inFlightAutomationRunIds: string[] = []) {
  let recorded = false
  const deps = {
    userDataPath: '/unused',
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
    readCatalog: () => ({ repos: [], folderWorkspaces: [], projectGroups: [] }),
    exportManifest: () => ({
      manifest: {},
      blockers: [],
      inFlightAutomationRunIds,
      workspaceIds: ['wt-moving'],
      workspaceKeys: ['wt-moving'],
      worktrees: [],
      automationsToReenable: []
    }),
    refreshTerminals: async () => {
      recorded = true
      return true
    },
    gateInputs: async () => ({
      panes: recorded
        ? [
            {
              paneKey: 'tab-1:leaf-1',
              foreground: 'process-running' as const,
              scrollbackBytes: 1
            }
          ]
        : [],
      chats: [],
      runningAutomationRunIds: [],
      activeDispatchIds: []
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads only these.
  return deps as unknown as WslMoveDriverDeps
}

async function blockersOf(deps: WslMoveDriverDeps) {
  const prepared = await prepareWslMove(deps, { distro: 'Ubuntu' }, 'move-1', new Date(0))
  expect(prepared).toHaveProperty('blockers')
  return (prepared as WslMovePrepared).blockers
}

describe("a planned move's terminal gate", () => {
  it("counts a restored pane main recorded only after the plan's census", async () => {
    expect(await blockersOf(relaunchedDeps())).toEqual([
      {
        kind: 'process-running',
        ids: ['tab-1:leaf-1'],
        actions: ['end', 'skip-project']
      }
    ])
  })

  it('waits on an automation run the export held back', async () => {
    const deps = relaunchedDeps(['run-1'])
    expect(
      await blockersOf({
        ...deps,
        refreshTerminals: async () => true,
        gateInputs: async () => ({
          panes: [],
          chats: [],
          runningAutomationRunIds: [],
          activeDispatchIds: []
        })
      })
    ).toEqual([
      {
        kind: 'automation-running',
        ids: ['run-1'],
        actions: ['wait', 'skip-project']
      }
    ])
  })
})

it('refuses before anything pauses when the host’s server cannot prove its distro', async () => {
  const deps = relaunchedDeps()
  const connectHost = async (distro: string) => {
    const host = await deps.connectHost(distro)
    return host && { ...host, serverState: 'restart-offered' as const }
  }
  expect(
    await prepareWslMove({ ...deps, connectHost }, { distro: 'Ubuntu' }, 'move-1', new Date(0))
  ).toMatchObject({
    outcome: 'refused',
    code: 'wsl_move_host_update_required',
    detail: 'host-distro-id-unproven'
  })
})
