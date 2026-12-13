import { describe, expect, it, vi } from 'vitest'
import type {
  WslMoveProgressEvent,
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

  it('counts a run that threw after the pause, and lets a throw before it through', async () => {
    const threw = (steps: WslMoveProgressStep[]) =>
      runWslMoveNotingPause({ progress: vi.fn() }, async (wrapped) => {
        for (const step of steps) {
          wrapped.progress({ distro: 'Ubuntu', step })
        }
        throw new Error('boom')
      })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(threw(['pausing-terminals', 'copying'])).resolves.toMatchObject({
      outcome: 'refused',
      paused: true
    })
    await expect(threw(['preparing'])).rejects.toThrow('boom')
  })

  it('counts a run whose window update threw once the pause began', async () => {
    const progress = vi.fn((_event: WslMoveProgressEvent) => {
      throw new Error('window gone')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await runWslMoveNotingPause({ progress }, async (wrapped) => {
      wrapped.progress({ distro: 'Ubuntu', step: 'pausing-terminals' })
      return transient
    })
    expect(result).toMatchObject({ paused: true })
  })
})
