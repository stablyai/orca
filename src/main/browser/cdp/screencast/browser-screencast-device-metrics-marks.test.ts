import { EventEmitter } from 'node:events'
import type { Debugger, WebContents } from 'electron'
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
import { sendGuestViewportMetricsCommands } from '../debugger/guest-cdp-command'
import { createBrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import { createBrowserScreencastEmulatedViewport } from './browser-screencast-emulated-viewport'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'

const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }
/** A phone viewer's stream; the device metrics read only its viewport. */
const streamOptions = (): BrowserScreencastOptions => ({
  format: 'jpeg',
  quality: 70,
  maxWidth: 1170,
  maxHeight: 2532,
  everyNthFrame: 1,
  minFrameIntervalMs: 16,
  onFrame: () => true,
  holdPaint: () => () => {},
  viewportWidth: 390,
  viewportHeight: 844,
  deviceScaleFactor: 3,
  mobile: true
})

let nextId = 1200
const guests: EventEmitter[] = []

/** A page whose viewport commands record the page's mark as each one is sent. */
function makePage(): { guest: WebContents; dbg: Debugger; sent: [string, unknown][] } {
  const sent: [string, unknown][] = []
  const sendCommand = async (method: string): Promise<unknown> => {
    sent.push([method, browserGuestDrive(guest)])
    return {}
  }
  const dbg = { isAttached: () => true, sendCommand }
  const page = Object.assign(new EventEmitter(), {
    id: nextId++,
    isDestroyed: () => false,
    isCrashed: () => false,
    isOffscreen: () => false,
    debugger: dbg
  })
  guests.push(page)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the viewport path and drive marks read only these members.
  const guest = page as unknown as WebContents
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the device metrics only check attachment and send commands.
  return { guest, dbg: dbg as unknown as Debugger, sent }
}

afterEach(() => {
  for (const guest of guests.splice(0)) {
    guest.emit('destroyed')
  }
})

describe('a viewport change marks the page only for the sender named with it', () => {
  it('marks a viewport batch sent for a paired device, never for the call it runs in', async () => {
    const paired = makePage()
    await sendGuestViewportMetricsCommands(paired.guest, {}, {}, undefined, PAIRED_PERSON)
    expect(paired.sent).toEqual([
      ['Emulation.setDeviceMetricsOverride', MARKED],
      ['Emulation.setVisibleSize', MARKED]
    ])
    const desktop = makePage()
    await runWithActiveRpcCaller(PAIRED_PERSON, () =>
      sendGuestViewportMetricsCommands(desktop.guest, {}, {}, undefined, DESKTOP_RPC_CALLER)
    )
    await runWithActiveRpcCaller(PAIRED_PERSON, () =>
      sendGuestViewportMetricsCommands(desktop.guest, {}, {}, undefined, undefined)
    )
    expect(desktop.sent.map(([, mark]) => mark)).toEqual([null, null, null, null])
  })

  it('marks the device metrics’ apply and both clears only for the provenance they carry', async () => {
    const options = streamOptions()
    const { guest, dbg, sent } = makePage()
    const metrics = createBrowserScreencastDeviceMetrics(guest, dbg, options)
    // A stream's later change runs inside whatever call came last: none of it is the sender.
    await runWithActiveRpcCaller(PAIRED_PERSON, () => metrics.apply())
    await runWithActiveRpcCaller(PAIRED_PERSON, () => metrics.clear())
    expect(sent.map(([, mark]) => mark)).toEqual([null, null, null])
    options.viewportWidth = 400
    await metrics.apply({ provenance: PAIRED_PERSON })
    releaseBrowserGuestDrive(guest)
    await metrics.clear(undefined, PAIRED_PERSON)
    releaseBrowserGuestDrive(guest)
    await metrics.apply({ provenance: DESKTOP_RPC_CALLER })
    // With a deadline, as a viewer's timed change sends it.
    await metrics.clear(Number.MAX_SAFE_INTEGER, PAIRED_PERSON)
    expect(sent.slice(3)).toEqual([
      ['Emulation.setDeviceMetricsOverride', MARKED],
      ['Emulation.setVisibleSize', MARKED],
      ['Emulation.clearDeviceMetricsOverride', MARKED],
      ['Emulation.setDeviceMetricsOverride', null],
      ['Emulation.setVisibleSize', null],
      ['Emulation.clearDeviceMetricsOverride', MARKED]
    ])
  })
})

describe('the emulated viewport credits each apply to the request it applies', () => {
  function emulated(initialProvenance?: RpcCallerIdentity) {
    const page = makePage()
    const options = streamOptions()
    const deviceMetrics = createBrowserScreencastDeviceMetrics(page.guest, page.dbg, options)
    const viewport = createBrowserScreencastEmulatedViewport({
      webContents: page.guest,
      options,
      deviceMetrics,
      onViewport: () => {},
      reemulate: async () => {},
      initialProvenance
    })
    const marks = (): unknown[] =>
      page.sent.filter(([method]) => method !== 'Emulation.setVisibleSize').map(([, m]) => m)
    return { ...page, deviceMetrics, viewport, marks }
  }
  const sized = (viewportWidth: number) => ({ ...streamOptions(), viewportWidth })
  const asked = { includeRequestProvenance: true }

  it('never lends a paired request’s sender to a desktop request that superseded it', async () => {
    const { viewport, marks } = emulated()
    viewport.request(sized(400), PAIRED_PERSON)
    // The paired apply reads its sender, then waits; the desktop's request arrives meanwhile.
    const pairedApply = viewport.applyDeviceMetricsOverride(asked)
    viewport.request(sized(500), DESKTOP_RPC_CALLER)
    const desktopApply = viewport.applyDeviceMetricsOverride(asked)
    await expect(pairedApply).resolves.toBe(false)
    await expect(desktopApply).resolves.toBe(true)
    expect(marks()).toEqual([null])
  })

  it('marks the first apply for the starter and a request’s own apply once, never a snapshot', async () => {
    const { guest, viewport, deviceMetrics, marks } = emulated(PAIRED_PERSON)
    await viewport.applyInitialDeviceMetrics(() => false)
    releaseBrowserGuestDrive(guest)
    viewport.request(sized(400), PAIRED_PERSON)
    // A snapshot after a navigation re-asserts the metrics, for no viewer: it marks nothing.
    deviceMetrics.invalidateForNavigation()
    await viewport.applyDeviceMetricsOverride()
    // The viewer's own apply marks for it once; then the request is spent.
    deviceMetrics.invalidateForNavigation()
    await viewport.applyDeviceMetricsOverride(asked)
    releaseBrowserGuestDrive(guest)
    deviceMetrics.invalidateForNavigation()
    await viewport.applyDeviceMetricsOverride(asked)
    expect(marks()).toEqual([MARKED, null, MARKED, null])
  })
})
