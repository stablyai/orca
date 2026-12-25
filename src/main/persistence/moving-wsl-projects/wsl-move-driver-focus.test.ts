import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'
import { WslMovePauseCutShortError } from './quiescence/wsl-move-terminals-stopped'
import type { WslMoveProgressEvent } from '../../../shared/wsl-move/wsl-move-driver-types'

const calls = vi.hoisted((): string[] => [])
const journalSleptWslMove = vi.hoisted(() => vi.fn())

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => ({
    host: { environmentId: 'env-1', name: 'Ubuntu' },
    plan: { distro: 'Ubuntu', mappedDrives: [] },
    exported: {},
    scope: {
      workspaceIds: ['repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p'],
      workspaceKeys: new Set()
    },
    blockers: []
  })
}))
vi.mock('./execution/wsl-move-driver-pause', () => ({
  pauseWslMoveScope: async (deps: WslMoveDriverDeps) => {
    calls.push('pause')
    const cutShort = await deps.quiesce.sleepWorkspaces([], []).then(
      () => false,
      () => true
    )
    if (cutShort) {
      return { outcome: 'refused', code: 'wsl_move_pause_failed' }
    }
    return { panes: [] }
  }
}))
vi.mock('./terminal-state/wsl-move-slept-scrollback', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSleptScrollback: async () => ({ buffers: new Map(), problems: [], dispose: () => {} })
}))
vi.mock('./execution/wsl-move-driver-journal', () => ({ journalSleptWslMove }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isWslDistroRunningForBackgroundWork: async () => true
}))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')

const FOCUS = {
  activeWorktreeId: 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p',
  activeWorkspaceKey: null,
  activeWorkspaceExecutionHostId: null
}

async function runRefusedMove(
  focus: typeof FOCUS,
  sleepWorkspaces: WslMoveDriverDeps['quiesce']['sleepWorkspaces'] = async () => ({
    failedWorktreeIds: []
  })
): Promise<WslMoveProgressEvent[]> {
  journalSleptWslMove.mockResolvedValue({ outcome: 'refused', code: 'wsl_move_cancelled' })
  const events: WslMoveProgressEvent[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these before its journal.
  const deps = {
    newMigrationId: () => 'move-1',
    now: () => new Date(0),
    progress: (event: WslMoveProgressEvent) => events.push(event),
    quiesce: { sleepWorkspaces },
    sessionFocus: () => {
      calls.push('focus')
      return focus
    }
  } as unknown as WslMoveDriverDeps
  await moveProjectsToWslHost(deps, { distro: 'Ubuntu' })
  return events
}

describe("the move's focus before its pause", () => {
  beforeEach(() => {
    calls.length = 0
    journalSleptWslMove.mockReset()
  })

  it('is read before the pause clears it, and journaled with the move', async () => {
    const events = await runRefusedMove(FOCUS)
    expect(calls).toEqual(['focus', 'pause'])
    expect(journalSleptWslMove.mock.calls[0]?.[5]).toEqual(FOCUS)
    // Refused after the pause: the run's end hands the window back the focus it cleared.
    expect(events.at(-1)).toMatchObject({
      result: { outcome: 'refused' },
      focusBeforePause: FOCUS
    })
  })

  it('is never handed back when it named a workspace outside the move', async () => {
    const events = await runRefusedMove({ ...FOCUS, activeWorktreeId: 'repo-9::C:\\src\\other' })
    expect(events.at(-1)).toMatchObject({ result: { outcome: 'refused' } })
    expect(events.at(-1)).not.toHaveProperty('focusBeforePause')
  })

  it.each([
    [
      'refused after the pause',
      async () => ({ failedWorktreeIds: [], terminalsStoppedIn: ['wt'] })
    ],
    [
      'whose pause was cut short',
      async () => {
        throw new WslMovePauseCutShortError(new Error('project_move_pause_failed'), ['wt'])
      }
    ]
  ])('names the workspaces left asleep by a move %s', async (_, sleepWorkspaces) => {
    const events = await runRefusedMove(FOCUS, sleepWorkspaces)
    expect(events.at(-1)?.result).toMatchObject({
      outcome: 'refused',
      putToSleepWorkspaceIds: ['wt']
    })
  })
})
