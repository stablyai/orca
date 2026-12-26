// @orca-isolated-worker -- vi.mock replaces the contact-loss module the board clears.
import { expect, it, vi } from 'vitest'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { WslHostStatusBoard } from './wsl-host-status-board'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

const ENV = 'wsl:Ubuntu'
const status = (state: WslHostStatus['state']): WslHostStatus => ({
  environmentId: ENV,
  distro: 'Ubuntu',
  state,
  detail: null
})

it("tells every window that a person's start is under way, and takes it back when it fails silently", async () => {
  const seen: unknown[] = []
  const board = new WslHostStatusBoard((s) => seen.push([s.state, s.startingForUser === true]))
  board.set(status('distro-stopped'))
  // Nobody asked for this one: the distro was started outside Orca.
  board.set(status('connecting'))
  board.set(status('distro-stopped'))
  const start = board.duringUserStart(ENV, async () => {
    board.set(status('connecting'))
    throw new Error('gone')
  })
  await expect(start).rejects.toThrow('gone')
  expect(seen).toEqual([
    ['distro-stopped', false],
    ['connecting', false],
    ['distro-stopped', false],
    ['connecting', true],
    ['connecting', false]
  ])
})
