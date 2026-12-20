import { expect, it, vi } from 'vitest'

const state = vi.hoisted(() => {
  const owner = { mainFrame: {}, isDestroyed: () => false }
  const stranger = { mainFrame: {}, isDestroyed: () => false }
  return {
    owner,
    stranger,
    guest: { isDestroyed: () => false, hostWebContents: owner },
    handlers: new Map<
      string,
      (event: { sender: typeof owner; senderFrame: object }, value: unknown) => void
    >()
  }
})

vi.mock('electron', () => ({
  ipcMain: { on: (channel: string, handler: never) => state.handlers.set(channel, handler) },
  webContents: { fromId: () => state.guest },
  BrowserWindow: {},
  screen: {}
}))

import { installScreencastFitScaleReporting } from './browser-screencast-fit-scale'
import { scaleGuestCdpInput } from '../debugger/guest-cdp-input-scale'
import { BROWSER_SCREENCAST_FIT_SCALE_CHANNEL } from '../../../../shared/browser/runtime/runtime-browser-screencast-contracts'

it('accepts fit feedback only from the guest owner main frame', () => {
  installScreencastFitScaleReporting()
  const report = state.handlers.get(BROWSER_SCREENCAST_FIT_SCALE_CHANNEL)!
  report({ sender: state.owner, senderFrame: state.owner.mainFrame }, { guestId: 1, scale: 0.5 })
  report(
    { sender: state.stranger, senderFrame: state.stranger.mainFrame },
    { guestId: 1, scale: 0.1 }
  )
  report({ sender: state.owner, senderFrame: {} }, { guestId: 1, scale: 0.2 })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only guest identity is read; no native methods run.
  const guest = state.guest as unknown as Parameters<typeof scaleGuestCdpInput>[0]
  expect(
    scaleGuestCdpInput(
      guest,
      'Input.dispatchMouseEvent',
      { type: 'mouseWheel', x: 10, y: 20, deltaY: 200 },
      undefined,
      0
    )
  ).toEqual({ type: 'mouseWheel', x: 10, y: 20, deltaY: 100 })
})
