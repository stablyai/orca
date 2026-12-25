import { expect, it, vi } from 'vitest'
import { launchWslRelayWithInstall, type WslRelayLaunchIo } from './wsl-hook-relay-launch'

it.each([
  ['a retry', { code: 1, stderr: 'Catastrophic failure' }],
  ['the install', { code: 127, stderr: '' }]
])('starts nothing in a distro that stopped before %s', async (_step, exit) => {
  const spawnRelay = vi.fn()
  const runInstall = vi.fn()
  const onFailure = vi.fn()
  const io: Partial<WslRelayLaunchIo> = {
    spawnRelay,
    runInstall,
    readBundle: () => Buffer.from(''),
    waitForSentinel: async () => {
      throw Object.assign(new Error('startup failed'), { startup: { kind: 'exit', ...exit } })
    },
    transientRetryDelayMs: 0
  }
  await launchWslRelayWithInstall({
    distro: 'Ubuntu',
    env: {},
    bundleJsPath: 'relay.js',
    version: '1',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every member is set above
    io: io as WslRelayLaunchIo,
    isDisposed: () => false,
    isBlocked: async () => true,
    onChild: () => {},
    onNoNode: () => {},
    onFailure,
    connect: async () => {}
  })
  expect(spawnRelay).toHaveBeenCalledOnce()
  expect(runInstall).not.toHaveBeenCalled()
  expect(onFailure).toHaveBeenCalledOnce()
})
