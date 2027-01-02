import { ipcMain } from 'electron'
import { expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    on: () => {}
  },
  BrowserWindow: { fromWebContents: () => null }
}))

import { openServerSubscription } from '../subscriptions/runtime-environment-subscription-handlers'
import { registerRuntimeEnvironmentPassiveHandlers } from './runtime-environment-connectivity-handlers'

const SIGN_IN_METHODS = ['browser.profileReadSourceCookies']

it("never lets a window ask a paired server for its browsers' sign-ins", async () => {
  const trusted = () => true
  registerRuntimeEnvironmentPassiveHandlers(
    {
      ipc: ipcMain,
      isHostWindowDocument: trusted,
      isFullTrustDocument: trusted,
      isAppWindowDocument: trusted
    },
    () => '/no-servers'
  )
  const call = handlers.get('runtimeEnvironments:call')
  for (const method of SIGN_IN_METHODS) {
    const args = { selector: 'server', method, params: { browserFamily: 'chrome' } }
    await expect(call?.({}, args)).resolves.toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    await expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before either is used.
      openServerSubscription({} as never, {} as never, args, () => true)
    ).rejects.toThrow("A window can't ask a server")
  }
})
