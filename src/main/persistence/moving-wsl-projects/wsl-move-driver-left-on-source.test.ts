// A run that reaches the host says which projects its plan left on this computer: an automatic
// move has no dialog, so the orchestrator's notice reads them from the result.
import { describe, expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'
import type { WslMoveResult } from '../../../shared/wsl-move/wsl-move-driver-types'

const REFUSED = [{ kind: 'repo', id: 'app', reason: 'host-path-conflict' }]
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
    plan: { distro: 'Ubuntu', mappedDrives: [], refused: REFUSED },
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
// The re-export under the fence fails, so the run asks the reset: committed, or no answer.
const resetWslMoveToZero = vi.hoisted(() => vi.fn())
vi.mock('./cutover-recovery/wsl-move-reset', () => ({ resetWslMoveToZero }))
vi.mock('./execution/wsl-move-driver-finish', () => ({ finishWslMove: async () => MOVED }))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')

describe('a run that reached the host', () => {
  const run = async (): Promise<WslMoveResult> => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these on this path.
    const deps = {
      newMigrationId: () => 'move-1',
      now: () => new Date(0),
      progress: () => {},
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
      gateInputs: () => ({})
    } as unknown as WslMoveDriverDeps
    return moveProjectsToWslHost(deps, { distro: 'Ubuntu' })
  }

  it('returns the projects its plan left on this computer', async () => {
    resetWslMoveToZero.mockResolvedValueOnce({
      outcome: 'committed',
      cutover: { manifest: { source: { distro: 'Ubuntu' } } }
    })
    expect(await run()).toMatchObject({ outcome: 'moved', refused: REFUSED })
  })

  it.each([
    [{ outcome: 'reset' }, 'reset'],
    [{ outcome: 'unverifiable', reason: 'no answer' }, 'waiting-for-host']
  ])('keeps the code of the error it was put back for (%o)', async (reset, outcome) => {
    resetWslMoveToZero.mockResolvedValueOnce(reset)
    expect(await run()).toMatchObject({ outcome, errorCode: 'EBUSY' })
  })

  it('returns them when it waits for the host to answer', async () => {
    resetWslMoveToZero.mockRejectedValueOnce(new Error('host unreachable'))
    expect(await run()).toMatchObject({
      outcome: 'waiting-for-host',
      errorCode: 'EBUSY',
      refused: REFUSED
    })
  })
})
