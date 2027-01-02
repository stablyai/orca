/** Saved state the tests of the bridge's launch decision share. */
import { ready } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support'
import type { Repo } from '#shared/repository/repo-types'
import { wslBridgeHoldProjectRoots } from './wsl-bridge-hold-project-roots'
import type { WslBridgeProjectRoots } from './setup-failures/wsl-host-setup-failures'
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveOrchestratorState } from '#shared/wsl-move/wsl-move-orchestrator-types'

/** The projects as a launch reads them. */
export const rootsOf =
  (repos: () => Repo[]): WslBridgeProjectRoots =>
  (except) =>
    wslBridgeHoldProjectRoots(
      { getRepos: repos, getFolderWorkspaces: () => [], getAllWorktreeMeta: () => ({}) },
      except
    )

export const DAY = 24 * 60 * 60_000
export const NOW = 400 * DAY

export const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo'

export const computer = { deviceId: 'computer', scope: 'runtime', pairedAt: 0, lastSeenAt: 0 }
export const phone = (lastSeenAt: number) => ({
  deviceId: 'phone',
  scope: 'mobile',
  parentDeviceId: 'computer',
  pairedAt: 0,
  lastSeenAt
})

export const moveIn = (state: WslMoveOrchestratorState) =>
  new Map([['ubuntu', { distro: 'Ubuntu', state, attempts: 0, appVersion: '1', updatedAt: NOW }]])

export const NOTHING_NEW: WslMoveRefusal = { outcome: 'refused', code: 'wsl_move_nothing_new' }
export const moved = (migrationId: string) =>
  ({ outcome: 'moved', migrationId, phase: 'retained', reloadRequired: true }) as const
export const leaving = (reason: string): WslMoveRefusal => ({
  ...NOTHING_NEW,
  refused: [{ kind: 'repo', id: 'r', reason }]
})

/** A ready check that covers only some of the projects. */
export const oneOfTwo = { ...ready('Ubuntu'), later: [{ kind: 'repo' as const, id: 'r2' }] }
