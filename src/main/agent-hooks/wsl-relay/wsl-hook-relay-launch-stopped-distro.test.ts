import { expect, it, vi } from 'vitest'
import { launchWslRelayWithInstall, type WslRelayLaunchIo } from './wsl-hook-relay-launch'

async function launchFailing(
  exit: { code: number; stderr: string },
  gate: { isBlocked: () => Promise<boolean>; isDisposed: () => boolean }
) {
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
    ...gate,
    onChild: () => {},
    onNoNode: () => {},
    onFailure,
    connect: async () => {}
  })
  return { spawnRelay, runInstall, onFailure }
}

it.each([
  ['a retry', { code: 1, stderr: 'Catastrophic failure' }],
  ['the install', { code: 127, stderr: '' }]
])('starts nothing in a distro that stopped before %s', async (_step, exit) => {
  const { spawnRelay, runInstall, onFailure } = await launchFailing(exit, {
    isBlocked: async () => true,
    isDisposed: () => false
  })
  expect(spawnRelay).toHaveBeenCalledOnce()
  expect(runInstall).not.toHaveBeenCalled()
  expect(onFailure).toHaveBeenCalledOnce()
})

it('installs nothing once disposed while the running check was read', async () => {
  let disposed = false
  const { runInstall } = await launchFailing(
    { code: 127, stderr: '' },
    {
      isBlocked: async () => {
        disposed = true
        return false
      },
      isDisposed: () => disposed
    }
  )
  expect(runInstall).not.toHaveBeenCalled()
})
