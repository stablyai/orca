import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { trackPtyStart } from '../../pty/spawn/pty-starts-in-progress'
import { holdForTerminalStarts } from './wsl-move-terminal-starts-hold'

const MOVING = 'repo-1::/home/dev/repo-1'
let ends: (() => void)[] = []
const look = (automatic = true) => holdForTerminalStarts([MOVING], 'Ubuntu', automatic)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  ends.forEach((end) => end())
  ends = []
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('waits for a terminal starting in the move’s own projects, and goes on once it runs', async () => {
  const end = trackPtyStart({ worktreeId: MOVING })
  ends.push(end, trackPtyStart({ worktreeId: 'repo-2::/home/dev/repo-2' }))
  const held = vi.fn()
  void look().then(held)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(held).not.toHaveBeenCalled()
  end()
  await vi.advanceTimersByTimeAsync(0)
  expect(held).toHaveBeenCalledWith([])
})

it('holds Orca’s own move twice for a start that never ends, then goes on; the user’s goes on at once', async () => {
  ends.push(trackPtyStart({ worktreeId: MOVING }))
  const after20s = async (automatic?: boolean) => {
    const held = look(automatic)
    await vi.advanceTimersByTimeAsync(20_000)
    return held
  }
  expect(await after20s()).toEqual([MOVING])
  expect(await after20s()).toEqual([MOVING])
  expect(await after20s()).toEqual([])
  expect(await after20s(false)).toEqual([])
})
