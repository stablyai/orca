import { afterEach, expect, it, vi } from 'vitest'
import type { WslHostService } from '../../wsl/host-lifecycle/wsl-host-service'
import { setWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { registerWslHostHandlers } from './wsl-host-handlers'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', async (original) => ({
  ...(await original<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel)
  }
}))
vi.mock('./wsl-host-service-availability', () => ({ canCreateWslHostService: () => true }))

afterEach(() => setWslHostService(null))

it('tells the host service which focus Orca chose itself', async () => {
  const focusHost = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registering and focusing call only these.
  setWslHostService({ focusHost, onStatusesChanged: () => () => {} } as unknown as WslHostService)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with a service in place, registering reads only the settings.
  await registerWslHostHandlers({
    store: { getSettings: () => ({}), onSettingsChanged: () => () => {} },
    getUserDataPath: () => '/unused',
    invalidateTransport: () => {}
  } as never)
  const focus = handlers.get('wslHosts:focusHost')
  await focus?.({}, { environmentId: 'wsl:qarun', automatic: true })
  await focus?.({}, { environmentId: 'wsl:qarun' })
  expect(focusHost.mock.calls).toEqual([
    ['wsl:qarun', true],
    ['wsl:qarun', false]
  ])
})
