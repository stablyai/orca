import { expect, it, vi } from 'vitest'
import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

const distro = vi.hoisted(() => ({ running: true }))
vi.mock('../../../wsl/discovery/wsl-background-distro-gate', () => ({
  isWslDistroRunningForBackgroundWork: async () => distro.running
}))
const { reportWslMoveRunEnd } = await import('./wsl-move-driver-run-end')

const refused: WslMoveResult = { outcome: 'refused', code: 'wsl_move_pause_failed' }
const waiting: WslMoveResult = {
  outcome: 'waiting-for-host',
  migrationId: 'move-1',
  detail: 'host silent'
}

it.each([
  { result: refused, running: true, resumed: ['now'] },
  { result: refused, running: false, resumed: ['user-input'] },
  { result: waiting, running: true, resumed: ['user-input'] }
])(
  'after $result.outcome with the distro running: $running, paused windows resume $resumed',
  async ({ result, running, resumed }) => {
    distro.running = running
    const calls: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run end reads only these.
    const deps = {
      progress: () => {},
      resumePausedWorkspaces: (when: string) => calls.push(when)
    } as unknown as WslMoveDriverDeps
    await reportWslMoveRunEnd(deps, 'Ubuntu', async () => result)
    expect(calls).toEqual(resumed)
  }
)
