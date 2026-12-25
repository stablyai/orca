import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'

const calls = vi.hoisted((): string[] => [])

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => {
    calls.push('prepare')
    return {
      host: { environmentId: 'env-1', name: 'Ubuntu' },
      plan: { distro: 'Ubuntu', mappedDrives: [] },
      exported: {},
      scope: { workspaceIds: ['repo-1::\\\\wsl.localhost\\Ubuntu\\p'], workspaceKeys: new Set() },
      blockers: []
    }
  }
}))
vi.mock('./execution/wsl-move-driver-pause', () => ({
  pauseWslMoveScope: async () => {
    calls.push('pause')
    return { outcome: 'refused', code: 'wsl_move_pause_failed', detail: 'terminals-changed' }
  }
}))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isWslDistroRunningForBackgroundWork: async () => true
}))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')

function depsWith(mayPause?: () => boolean): WslMoveDriverDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these before its pause.
  return {
    newMigrationId: () => 'move-1',
    now: () => new Date(0),
    progress: () => {},
    resumePausedWorkspaces: () => {},
    sessionFocus: () => ({
      activeWorktreeId: null,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null
    }),
    ...(mayPause ? { mayPause } : {})
  } as unknown as WslMoveDriverDeps
}

describe('the last check before a move pauses anything', () => {
  beforeEach(() => {
    calls.length = 0
  })

  it('ends the move as cancelled once prepared, before any pause, when it says no', async () => {
    const mayPause = vi.fn(() => {
      calls.push('may-pause')
      return false
    })
    const result = await moveProjectsToWslHost(depsWith(mayPause), { distro: 'Ubuntu' })
    expect(result).toMatchObject({ outcome: 'refused', code: 'wsl_move_cancelled' })
    expect(calls).toEqual(['prepare', 'may-pause'])
  })

  it('goes on to the pause when it says yes, or is not asked', async () => {
    await moveProjectsToWslHost(
      depsWith(() => true),
      { distro: 'Ubuntu' }
    )
    await moveProjectsToWslHost(depsWith(), { distro: 'Ubuntu' })
    expect(calls).toEqual(['prepare', 'pause', 'prepare', 'pause'])
  })
})
