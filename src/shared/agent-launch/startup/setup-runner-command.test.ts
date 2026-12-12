import { expect, it } from 'vitest'
import { wslUncToLinuxPath } from './setup-runner-command'

it("gives the guest the Linux name for WSL's stand-in characters in a worktree path", () => {
  expect(wslUncToLinuxPath('\\\\wsl.localhost\\Ubuntu\\home\\u\\projv2')).toBe('/home/u/proj:v2')
})
