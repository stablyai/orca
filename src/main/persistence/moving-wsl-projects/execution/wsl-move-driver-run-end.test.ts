import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveFocusBeforePause } from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveProgressEvent,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

const { isWslDistroRunningForBackgroundWork } = vi.hoisted(() => ({
  isWslDistroRunningForBackgroundWork: vi.fn(async (_distro: string) => true)
}))
vi.mock('../../../wsl/discovery/wsl-background-distro-gate', () => ({
  isWslDistroRunningForBackgroundWork
}))

const { reportWslMoveRunEnd, wslMoveFocusInScope } = await import('./wsl-move-driver-run-end')

const WORKTREE = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p'
const FOCUS: WslMoveFocusBeforePause = {
  activeWorktreeId: WORKTREE,
  activeWorkspaceKey: null,
  activeWorkspaceExecutionHostId: null
}

async function lastEvent(result: WslMoveResult, focus: WslMoveFocusBeforePause | null = FOCUS) {
  const events: WslMoveProgressEvent[] = []
  let resumed: string | null = null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run end reads only these.
  const deps = {
    progress: (event: WslMoveProgressEvent) => events.push(event),
    resumePausedWorkspaces: (when: string) => (resumed = when)
  } as unknown as WslMoveDriverDeps
  await reportWslMoveRunEnd(
    deps,
    'Ubuntu',
    async () => result,
    () => focus
  )
  return { ...events.at(-1), resumed }
}

describe("a move's end after its pause", () => {
  beforeEach(() => {
    isWslDistroRunningForBackgroundWork.mockReset()
    isWslDistroRunningForBackgroundWork.mockResolvedValue(true)
  })

  it('gives nothing back when the distro stopped mid-move, so nothing wakes it (E9)', async () => {
    isWslDistroRunningForBackgroundWork.mockResolvedValue(false)
    const event = await lastEvent({ outcome: 'refused', code: 'wsl_move_pause_failed' })
    expect(event).toMatchObject({ result: { outcome: 'refused' }, resumed: 'user-input' })
    expect(event).not.toHaveProperty('focusBeforePause')
    expect(isWslDistroRunningForBackgroundWork).toHaveBeenCalledWith('Ubuntu')
  })

  it.each<WslMoveResult>([
    { outcome: 'refused', code: 'wsl_move_pause_failed' },
    { outcome: 'reset', migrationId: 'move-1', detail: 'put back' }
  ])('gives back the focus the pause cleared when nothing moved ($outcome)', async (result) => {
    expect(await lastEvent(result)).toMatchObject({
      result,
      focusBeforePause: FOCUS,
      resumed: 'now'
    })
  })

  it('gives nothing back when the move may have reached the host', async () => {
    const event = await lastEvent({
      outcome: 'waiting-for-host',
      migrationId: 'move-1',
      detail: 'host silent'
    })
    expect(event).not.toHaveProperty('focusBeforePause')
  })

  it('gives nothing back before the pause', async () => {
    const refused: WslMoveResult = { outcome: 'refused', code: 'wsl_move_host_unavailable' }
    expect(await lastEvent(refused, null)).not.toHaveProperty('focusBeforePause')
  })
})

describe("the focus a move's pause may give back", () => {
  const scope = [WORKTREE, 'folder:f-1']

  it('is the focus when it names a workspace in the move, a folder one included', () => {
    expect(wslMoveFocusInScope(FOCUS, scope)).toBe(FOCUS)
    const folder: WslMoveFocusBeforePause = {
      activeWorktreeId: null,
      activeWorkspaceKey: 'folder:f-1',
      activeWorkspaceExecutionHostId: null
    }
    expect(wslMoveFocusInScope(folder, scope)).toBe(folder)
  })

  it('is nothing when the focus was outside the move, or on no workspace', () => {
    expect(wslMoveFocusInScope({ ...FOCUS, activeWorktreeId: 'repo-9::C:\\other' }, scope)).toBe(
      null
    )
    expect(wslMoveFocusInScope({ ...FOCUS, activeWorktreeId: null }, scope)).toBe(null)
  })
})
