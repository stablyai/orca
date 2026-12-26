// A run put back after it reached the host keeps the code of the error that put it back.
import { describe, expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'
import type { WslMoveResult } from '../../../shared/wsl-move/wsl-move-driver-types'

const CUTOVER = { migrationId: 'move-1', startedAt: 0, manifestSha256: 'sha', phase: 'prepared' }
const MOVED: WslMoveResult = {
  outcome: 'moved',
  migrationId: 'move-1',
  phase: 'retained',
  reloadRequired: true
}

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => ({
    host: { environmentId: 'env-1', name: 'Ubuntu', catalog: {} },
    plan: { distro: 'Ubuntu', mappedDrives: [], refused: [] },
    exported: {},
    scope: { workspaceIds: [], workspaceKeys: new Set() },
    blockers: []
  })
}))
vi.mock('./execution/wsl-move-driver-pause', () => ({
  pauseWslMoveScope: async () => ({ panes: [] })
}))
vi.mock('./terminal-state/wsl-move-slept-scrollback', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSleptScrollback: async () => ({ buffers: new Map(), problems: [], dispose: () => {} })
}))
vi.mock('./execution/wsl-move-driver-journal', () => ({
  journalSleptWslMove: async () => CUTOVER
}))
vi.mock('./quiescence/wsl-move-quiesce', () => ({
  quiesceWslMove: async () => ({ outcome: 'quiesced', cutover: CUTOVER })
}))
// The re-export under the fence fails, so the run asks the reset.
const resetWslMoveToZero = vi.hoisted(() => vi.fn())
vi.mock('./cutover-recovery/wsl-move-reset', () => ({ resetWslMoveToZero }))
vi.mock('./execution/wsl-move-driver-finish', () => ({ finishWslMove: async () => MOVED }))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')

describe('a run put back after it reached the host', () => {
  const run = async (extra: Partial<WslMoveDriverDeps> = {}): Promise<WslMoveResult> => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these on this path.
    const deps = {
      newMigrationId: () => 'move-1',
      now: () => new Date(0),
      progress: () => {},
      resumePausedWorkspaces: () => {},
      sessionFocus: () => ({
        activeWorktreeId: null,
        activeWorkspaceKey: null,
        activeWorkspaceExecutionHostId: null
      }),
      userDataPath: '/nowhere',
      exportManifest: () => {
        throw Object.assign(new Error('export failed'), { code: 'EBUSY' })
      },
      quiesce: {},
      gateInputs: () => ({}),
      ...extra
    } as unknown as WslMoveDriverDeps
    return moveProjectsToWslHost(deps, { distro: 'Ubuntu' })
  }

  it.each([
    [{ outcome: 'reset' }, 'reset'],
    [{ outcome: 'unverifiable', reason: 'no answer' }, 'waiting-for-host']
  ])('keeps the code of the error it was put back for (%o)', async (reset, outcome) => {
    resetWslMoveToZero.mockResolvedValueOnce(reset)
    expect(await run()).toMatchObject({ outcome, errorCode: 'EBUSY' })
  })

  it('keeps it when the host does not answer the reset', async () => {
    resetWslMoveToZero.mockRejectedValueOnce(new Error('host unreachable'))
    expect(await run()).toMatchObject({ outcome: 'waiting-for-host', errorCode: 'EBUSY' })
  })

  it('pauses nothing while a terminal of its projects is still starting', async () => {
    const steps: string[] = []
    const result = await run({
      settleTerminalStarts: async () => ['repo-1::/r'],
      progress: ({ step }) => steps.push(step)
    })
    expect(result).toMatchObject({ outcome: 'refused', code: 'wsl_move_terminals_blocked' })
    expect(steps).not.toContain('pausing-terminals')
  })
})
