// @orca-isolated-worker -- vi.mock replaces the contact-loss module the board clears.
import { expect, it, vi } from 'vitest'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type {
  WslHostConnector,
  WslHostServiceDependencies
} from './connecting/wsl-host-connector-contract'
import { WslHostStatusBoard } from './wsl-host-status-board'
import { connectWslHostForUser } from './connecting/wsl-host-user-connect'

vi.mock('../../runtime/environments/status/runtime-environment-contact-loss', () => ({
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

it("keeps a person's failed start until their next one, or until the host is ready after all", async () => {
  const board = new WslHostStatusBoard(() => {})
  const failStart = () =>
    board.duringUserStart(ENV, async () => {
      board.set(status('connecting'))
      throw new Error('gone')
    })
  const failed = () => board.get(ENV)?.startFailedForUser === true
  board.set(status('distro-stopped'))
  await expect(failStart()).rejects.toThrow('gone')
  expect(failed()).toBe(true)
  // The failed status is saved first, so it can come after the refusal.
  for (const state of ['failed', 'distro-stopped', 'reconnecting'] as const) {
    board.set(status(state))
    expect(failed()).toBe(true)
  }
  // Also from a state other than stopped, the next try shows as a start again.
  const retry = board.duringUserStart(ENV, async () => {})
  expect(board.get(ENV)).toMatchObject({ state: 'reconnecting', startingForUser: true })
  expect(failed()).toBe(false)
  await retry
  board.set(status('distro-stopped'))
  await expect(failStart()).rejects.toThrow('gone')
  expect(failed()).toBe(true)
  board.set(status('ready'))
  expect(failed()).toBe(false)
  board.set(status('failed'))
  expect(failed()).toBe(false)
})

it("forgets a person's start, failed or still running, once they disconnect the host", async () => {
  const board = new WslHostStatusBoard(() => {})
  const marks = () => [board.get(ENV)?.startingForUser, board.get(ENV)?.startFailedForUser]
  board.set(status('distro-stopped'))
  const failing = async () => {
    board.set(status('connecting'))
    throw new Error('gone')
  }
  await expect(board.duringUserStart(ENV, failing)).rejects.toThrow('gone')
  expect(marks()).toEqual([undefined, true])
  board.endUserStart(ENV)
  expect(marks()).toEqual([undefined, undefined])
  board.set(status('distro-stopped'))
  const disconnected = board.duringUserStart(ENV, async () => {
    board.set(status('connecting'))
    board.endUserStart(ENV)
    throw new Error('gone')
  })
  await expect(disconnected).rejects.toThrow('gone')
  board.set(status('failed'))
  expect(marks()).toEqual([undefined, undefined])
})

it.each([
  ["a person's connect", {}, true],
  ['a background connect', { background: true }, undefined],
  ['a connect that may not boot the distro', { noBoot: true }, undefined]
])('marks a start only for %s', async (_, request, startingForUser) => {
  const board = new WslHostStatusBoard(() => {})
  board.set(status('distro-stopped'))
  await connectWslHostForUser(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a plain connect reads only these.
      deps: {
        userDataPath: () => '',
        isEnabled: () => true,
        hasServerFiles: () => true
      } as Partial<WslHostServiceDependencies> as WslHostServiceDependencies,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a plain connect calls only this.
      connector: {
        connect: async () => {
          board.set(status('connecting'))
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a plain connect ignores the result.
          return {} as never
        }
      } as Partial<WslHostConnector> as WslHostConnector,
      removing: new Set(),
      parked: new Set(),
      board
    },
    {
      kind: 'wsl',
      environmentId: ENV,
      distro: 'Ubuntu',
      localPort: 1,
      remotePort: 1,
      createdAt: 0
    },
    { withdrawPendingRemoval: false, ...request }
  )
  expect(board.get(ENV)?.startingForUser).toBe(startingForUser)
})
