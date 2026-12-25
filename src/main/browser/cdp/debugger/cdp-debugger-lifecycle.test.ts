import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'

vi.mock('../../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  invalidateBrowserGuestDiscardProtection: () => {}
}))

import { CdpBridgeState } from '../commands/cdp-bridge-state'
import { CdpDebuggerLifecycle } from './cdp-debugger-lifecycle'
import { acquireElectronDebugger } from './electron-debugger-lease'

it('restores lease-owned detach when agent bridge setup fails mid-enable', async () => {
  let attached = false
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
    },
    detach: () => {
      attached = false
    },
    sendCommand: vi.fn(async (method: string) => {
      if (method === 'DOM.enable') {
        throw new Error('Renderer stalled during DOM.enable')
      }
      return {}
    })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: lifecycle setup reads only id, state flags and debugger.
  const guest = Object.assign(new EventEmitter(), {
    id: 42,
    isDestroyed: () => false,
    isCrashed: () => false,
    debugger: dbg
  }) as unknown as WebContents

  const extensionLease = acquireElectronDebugger(guest)
  expect(dbg.isAttached()).toBe(true)

  const bridgeState = new CdpBridgeState({
    getActiveWebContentsId: () => 42,
    setActiveWebContentsId: () => {},
    getRegisteredTabs: () => new Map([['tab-42', 42]]),
    getTabIdForWebContentsId: () => 'tab-42',
    tabState: new Map(),
    commandQueues: new Map(),
    processingQueues: new Set()
  })
  const lifecycle = new CdpDebuggerLifecycle(bridgeState)
  await expect(lifecycle.ensureDebuggerAttached(guest)).rejects.toThrow(
    'Renderer stalled during DOM.enable'
  )

  extensionLease.release()
  expect(dbg.isAttached()).toBe(false)
})
