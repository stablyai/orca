import { describe, expect, it, vi } from 'vitest'
import type {
  WslMoveProgressStep,
  WslMoveResult
} from '../../../shared/wsl-move/wsl-move-driver-types'
import { runWslMoveNotingPause } from './wsl-move-orchestrator-paused-start'

const transient: WslMoveResult = { outcome: 'refused', code: 'wsl_move_host_unavailable' }

function runWith(steps: WslMoveProgressStep[], result: WslMoveResult) {
  const progress = vi.fn()
  const run = runWslMoveNotingPause({ progress }, async (wrapped) => {
    for (const step of steps) {
      wrapped.progress({ distro: 'Ubuntu', step })
    }
    return result
  })
  return { run, progress }
}

describe("which of Orca's moves spend an attempt", () => {
  it('marks a failure after the move paused the terminals, and still forwards progress', async () => {
    const { run, progress } = runWith(['preparing', 'pausing-terminals'], transient)
    expect(await run).toEqual({ ...transient, paused: true })
    expect(progress).toHaveBeenCalledTimes(2)
  })

  it('leaves unmarked a failure before any pause', async () => {
    const { run } = runWith(['preparing'], transient)
    expect(await run).toEqual(transient)
  })

  it("leaves unmarked the pause's own refusal before it slept anything", async () => {
    const blocked: WslMoveResult = { outcome: 'refused', code: 'wsl_move_terminals_blocked' }
    const { run } = runWith(['pausing-terminals'], blocked)
    expect(await run).toEqual(blocked)
  })
})
