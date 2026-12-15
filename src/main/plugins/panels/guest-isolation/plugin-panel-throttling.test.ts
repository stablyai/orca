import { EventEmitter } from 'node:events'
import type { BrowserWindow, WebContents } from 'electron'
import { expect, it } from 'vitest'
import { trackDeclarativePanelVisibility } from './plugin-panel-throttling'

it('keeps a delayed panel activation from waking a hidden owner across minimize and tab switches', () => {
  const ipc = new EventEmitter()
  const mainFrame = {}
  const owner = Object.assign(new EventEmitter(), {
    webContents: { ipc, mainFrame },
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false
  })
  let throttled = true
  const guest = Object.assign(new EventEmitter(), {
    id: 7,
    isDestroyed: () => false,
    getURL: () =>
      'orca-plugin-frame://0123456789abcdef/__orca/declarative-host.html?entry=index.js',
    setBackgroundThrottling: (allowed: boolean) => {
      throttled = allowed
    }
  })
  trackDeclarativePanelVisibility(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: implements owner events, visibility and scoped IPC.
    owner as unknown as BrowserWindow,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: implements guest lifecycle, URL and throttle controls.
    guest as unknown as WebContents,
    '0123456789abcdef'
  )
  const panel = (visible: boolean): void => {
    ipc.emit('plugins:declarativePanelVisible', { senderFrame: mainFrame }, 7, visible)
  }
  panel(true)
  expect(throttled).toBe(false)
  owner.emit('hide')
  panel(true)
  expect(throttled).toBe(true)
  owner.emit('show')
  expect(throttled).toBe(false)
  owner.emit('minimize')
  expect(throttled).toBe(true)
  panel(false)
  owner.emit('restore')
  expect(throttled).toBe(true)
  panel(true)
  guest.emit('render-process-gone')
  expect(throttled).toBe(true)
})
