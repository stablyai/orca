import { expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'
import { WslMovePauseCutShortError } from './quiescence/wsl-move-terminals-stopped'
import type { WslMoveProgressEvent } from '../../../shared/wsl-move/wsl-move-driver-types'

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => ({
    host: { environmentId: 'env-1', name: 'Ubuntu' },
    plan: { distro: 'Ubuntu', mappedDrives: [] },
    exported: {},
    scope: { workspaceIds: ['wt'], workspaceKeys: new Set() },
    blockers: []
  })
}))
vi.mock('./execution/wsl-move-driver-pause', () => ({
  pauseWslMoveScope: (deps: WslMoveDriverDeps) =>
    deps.quiesce.sleepWorkspaces([], []).then(
      () => ({ panes: [] }),
      () => ({ outcome: 'refused', code: 'wsl_move_pause_failed' })
    )
}))
vi.mock('./terminal-state/wsl-move-slept-scrollback', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSleptScrollback: async () => ({ buffers: new Map(), problems: [], dispose: () => {} })
}))
vi.mock('./execution/wsl-move-driver-journal', () => ({
  journalSleptWslMove: async () => ({ outcome: 'refused', code: 'wsl_move_cancelled' })
}))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isWslDistroRunningForBackgroundWork: async () => true
}))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')

it.each([
  [
    'refused after its pause',
    'wsl_move_cancelled',
    async () => ({ failedWorktreeIds: [], terminalsStoppedIn: ['wt'] })
  ],
  [
    'whose pause was cut short',
    'wsl_move_pause_failed',
    async () => {
      throw new WslMovePauseCutShortError(new Error('project_move_pause_failed'), ['wt'])
    }
  ]
])('names the workspaces left asleep by a move %s', async (_, code, sleepWorkspaces) => {
  const events: WslMoveProgressEvent[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these before its journal.
  const deps = {
    newMigrationId: () => 'move-1',
    now: () => new Date(0),
    progress: (event: WslMoveProgressEvent) => events.push(event),
    quiesce: { sleepWorkspaces },
    sessionFocus: () => ({
      activeWorktreeId: null,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null
    })
  } as unknown as WslMoveDriverDeps
  await moveProjectsToWslHost(deps, { distro: 'Ubuntu' })
  expect(events.at(-1)?.result).toMatchObject({
    outcome: 'refused',
    code,
    putToSleepWorkspaceIds: ['wt']
  })
})
