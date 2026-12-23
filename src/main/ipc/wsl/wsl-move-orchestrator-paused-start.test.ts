import { describe, expect, it, vi } from 'vitest'
import type { WslMoveResult } from '../../../shared/wsl-move/wsl-move-driver-types'
import { runWslMoveNotingPause } from './wsl-move-orchestrator-paused-start'

type Slept = { failedWorktreeIds: string[] }

const blocked: WslMoveResult = { outcome: 'refused', code: 'wsl_move_terminals_blocked' }

function deps(
  sleep = vi.fn(async (_ids: readonly string[], _pausedIds: readonly string[]): Promise<Slept> => ({
    failedWorktreeIds: []
  }))
) {
  return { quiesce: { sleepWorkspaces: sleep } }
}

describe("which of Orca's moves spend an attempt", () => {
  it('counts a refusal once the terminals were put to sleep (an automation started since the gate)', async () => {
    const sleep = vi.fn(
      async (_ids: readonly string[], _pausedIds: readonly string[]): Promise<Slept> => ({
        failedWorktreeIds: []
      })
    )
    const result = await runWslMoveNotingPause(deps(sleep), async (wrapped) => {
      await wrapped.quiesce.sleepWorkspaces(['w1'], ['w2'])
      return blocked
    })
    expect(result).toEqual({ ...blocked, paused: true })
    expect(sleep).toHaveBeenCalledWith(['w1'], ['w2'])
  })

  it("leaves unmarked a refusal before anything slept (the pause's own gate)", async () => {
    expect(await runWslMoveNotingPause(deps(), async () => blocked)).toEqual(blocked)
  })

  it('counts a run that threw once the sleep began, and lets a throw before it through', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failing = vi.fn(
      async (_ids: readonly string[], _pausedIds: readonly string[]): Promise<Slept> => {
        throw new Error('sleep threw')
      }
    )
    await expect(
      runWslMoveNotingPause(deps(failing), async (wrapped) => {
        await wrapped.quiesce.sleepWorkspaces(['w1'], [])
        return blocked
      })
    ).resolves.toMatchObject({ outcome: 'refused', paused: true })
    await expect(
      runWslMoveNotingPause(deps(), async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
  })
})
