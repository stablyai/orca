import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import {
  browserGuestDrive,
  releaseBrowserGuestDrive
} from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { registerAgentInputSuspension } from '../input/agent-input-injection'
import { cdpCommandActsOnPage } from './guest-cdp-acting-commands'
import { sendGuestCdpCommand } from './guest-cdp-command'

const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }

let nextId = 900
const guests: EventEmitter[] = []

function makeGuest(): WebContents {
  const guest = Object.assign(new EventEmitter(), {
    id: nextId++,
    isDestroyed: () => false,
    isCrashed: () => false,
    isOffscreen: () => false,
    setIgnoreMenuShortcuts: () => {},
    debugger: { sendCommand: async () => ({}) }
  })
  guests.push(guest)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the command path and drive marks read only these members.
  return guest as unknown as WebContents
}

afterEach(() => {
  for (const guest of guests.splice(0)) {
    guest.emit('destroyed')
  }
})

describe('which CDP commands act on the page', () => {
  it('counts input, gesture or mutating script runs, DOM edits, viewport changes and navigation, but no reads', () => {
    const acts = (method: string, params?: Record<string, unknown>, mutates = false): boolean =>
      cdpCommandActsOnPage(method, params, mutates)
    for (const method of [
      'Input.dispatchMouseEvent',
      'Input.insertText',
      'DOM.focus',
      'DOM.setFileInputFiles',
      'DOM.setAttributeValue',
      'DOM.removeNode',
      // A viewport change fires the page's resize handlers.
      'Emulation.setDeviceMetricsOverride',
      'Emulation.setVisibleSize',
      'Emulation.clearDeviceMetricsOverride',
      'Page.navigate',
      'Page.navigateToHistoryEntry',
      'Page.reload'
    ]) {
      expect(acts(method), method).toBe(true)
    }
    expect(acts('Runtime.evaluate', { userGesture: true })).toBe(true)
    expect(acts('Runtime.callFunctionOn', {}, true)).toBe(true)
    for (const method of [
      'Runtime.evaluate',
      'Runtime.callFunctionOn',
      'Page.captureScreenshot',
      'DOM.getBoxModel',
      'DOM.describeNode',
      'DOM.resolveNode',
      'Page.getFrameTree'
    ]) {
      expect(acts(method, { expression: '1' }), method).toBe(false)
    }
  })
})

describe('sendGuestCdpCommand marks the page for whoever sent the command', () => {
  it('marks for a proxy client whatever RPC call surrounds it, but never for a read', async () => {
    const guest = makeGuest()
    await sendGuestCdpCommand(guest, 'Runtime.evaluate', { expression: '1' }, undefined, {
      cdpProxy: true
    })
    await sendGuestCdpCommand(guest, 'DOM.getBoxModel', { nodeId: 1 }, undefined, {
      cdpProxy: true
    })
    expect(browserGuestDrive(guest)).toBeNull()
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      sendGuestCdpCommand(guest, 'Input.insertText', { text: 'a' }, undefined, { cdpProxy: true })
    )
    expect(browserGuestDrive(guest)).toEqual(MARKED)
  })

  it('marks script runs only with a gesture or when the caller says they change the page', async () => {
    const guest = makeGuest()
    const paired = (params: Record<string, unknown>, mutates?: boolean): Promise<unknown> =>
      runWithActiveRpcCaller(PAIRED_PERSON, () =>
        sendGuestCdpCommand(guest, 'Runtime.callFunctionOn', params, undefined, { mutates })
      )
    await paired({ functionDeclaration: 'function () { return this.value }' })
    expect(browserGuestDrive(guest)).toBeNull()
    await paired({ functionDeclaration: 'function () { this.value = "a" }' }, true)
    expect(browserGuestDrive(guest)).toEqual(MARKED)
    releaseBrowserGuestDrive(guest)
    await paired({ functionDeclaration: 'function () { this.click() }', userGesture: true })
    expect(browserGuestDrive(guest)).toEqual(MARKED)
  })

  it('leaves the desktop’s own and local commands unmarked', async () => {
    const guest = makeGuest()
    await sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      sendGuestCdpCommand(guest, 'Page.navigate', { url: 'https://example.com' })
    )
    expect(browserGuestDrive(guest)).toBeNull()
  })

  it('marks input as it is sent, after a desktop release during the injection wait', async () => {
    const guest = makeGuest()
    const marks: unknown[] = []
    const dispose = registerAgentInputSuspension(guest, async (suspended) => {
      if (suspended) {
        // The desktop user's input while the key waits for the page's shortcuts to step aside.
        releaseBrowserGuestDrive(guest)
        marks.push(browserGuestDrive(guest))
      }
    })
    Object.assign(guest.debugger, {
      sendCommand: async () => {
        marks.push(browserGuestDrive(guest))
        return {}
      }
    })
    try {
      await runWithActiveRpcCaller(PAIRED_PERSON, () =>
        sendGuestCdpCommand(guest, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'a' })
      )
    } finally {
      dispose()
    }
    expect(marks).toEqual([null, MARKED])
  })
})
