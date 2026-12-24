import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserManager } from '../browser-manager'
import { initializeBrowserProcessUserAgent } from '../../../identity/browser-process-user-agent'
import { createBrowserScreencastDeviceMetrics } from '../../../cdp/screencast/browser-screencast-device-metrics'
import { sendGuestCdpCommand } from '../../../cdp/debugger/guest-cdp-command'

const webContentsById = new Map<number, Electron.WebContents>()
const ipcEmitter = new EventEmitter()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/downloads', isReady: () => false, userAgentFallback: 'Chrome/140' },
  clipboard: { writeText: vi.fn() },
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcEmitter.on(channel, listener),
    removeListener: (channel: string, listener: (...args: unknown[]) => void) =>
      ipcEmitter.removeListener(channel, listener)
  },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: (id: number) => webContentsById.get(id) ?? null }
}))

initializeBrowserProcessUserAgent('clean')

type CdpOverride = (
  method: string,
  params: Record<string, unknown> | undefined
) => Error | null | undefined | Promise<Error | null | undefined>

type MockGuest = Electron.WebContents & {
  cdpState: {
    attached: boolean
    touchEnabled: boolean
    userAgent: string
    deviceMetrics: Record<string, unknown> | null
  }
  setCdpHook: (hook: CdpOverride | null) => void
}

function createMockRenderer(id: number): Electron.WebContents {
  const emitter = new EventEmitter()
  Object.assign(emitter, {
    id,
    isDestroyed: () => false,
    send: (_channel: string, payload: { token?: string }) => {
      if (payload?.token) {
        ipcEmitter.emit(
          'browser:screencastViewportReady',
          { sender: { id } },
          { token: payload.token }
        )
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: viewport pane messaging reads only id, isDestroyed, send, and EventEmitter methods.
  const renderer = emitter as unknown as Electron.WebContents
  webContentsById.set(id, renderer)
  return renderer
}

function createMockWebviewGuest(id: number): MockGuest {
  const cdpState: MockGuest['cdpState'] = {
    attached: true,
    touchEnabled: false,
    userAgent: '',
    deviceMetrics: null
  }
  let cdpHook: CdpOverride | null = null
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => cdpState.attached,
    attach: () => {
      cdpState.attached = true
    },
    detach: () => {
      cdpState.attached = false
      cdpState.touchEnabled = false
      cdpState.userAgent = ''
      cdpState.deviceMetrics = null
      dbg.emit('detach', {}, 'target_closed')
    },
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      const err = await cdpHook?.(method, params)
      if (err) {
        throw err
      }
      if (method === 'Emulation.setTouchEmulationEnabled') {
        cdpState.touchEnabled = params?.enabled === true
      } else if (method === 'Emulation.setUserAgentOverride') {
        cdpState.userAgent = typeof params?.userAgent === 'string' ? params.userAgent : ''
      } else if (method === 'Emulation.setDeviceMetricsOverride') {
        cdpState.deviceMetrics = params ?? {}
      } else if (method === 'Emulation.clearDeviceMetricsOverride') {
        cdpState.deviceMetrics = null
      }
      return {}
    }
  })

  const emitter = new EventEmitter()
  const guest = Object.assign(emitter, {
    id,
    debugger: dbg,
    mainFrame: { frameTreeNodeId: 1, url: 'https://example.com', isDestroyed: () => false },
    session: { id: 'session-1' },
    getType: () => 'webview',
    getURL: () => 'https://example.com',
    getTitle: () => 'Example',
    getUserAgent: () => 'Chrome/140',
    setUserAgent: () => {},
    isDestroyed: () => false,
    isCrashed: () => false,
    isOffscreen: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    isAudioMuted: () => false,
    setAudioMuted: () => {},
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setWindowOpenHandler: () => {},
    send: () => {},
    cdpState,
    setCdpHook: (hook: CdpOverride | null) => {
      cdpHook = hook
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: viewport management and CDP helpers only access the WebContents members defined above.
  const typed = guest as unknown as MockGuest
  webContentsById.set(id, typed)
  return typed
}

const MOBILE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }
const PAGE_ID = 'shared-tab-1'

let manager: BrowserManager
let guest: MockGuest
let renderer: Electron.WebContents

async function connectSizedViewer() {
  const viewerMetrics = createBrowserScreencastDeviceMetrics(guest, guest.debugger, {
    format: 'jpeg',
    quality: 80,
    maxWidth: 1024,
    maxHeight: 768,
    viewportWidth: 1024,
    viewportHeight: 768,
    deviceScaleFactor: 1,
    mobile: false,
    everyNthFrame: 1,
    minFrameIntervalMs: 16,
    onFrame: () => {},
    holdPaint: () => () => {}
  })
  await manager.setScreencastViewportInPane(PAGE_ID, guest.id, { width: 1024, height: 768 })
  expect(await viewerMetrics.apply()).toBe(true)
  return viewerMetrics
}

async function disconnectSizedViewer(
  viewerMetrics: ReturnType<typeof createBrowserScreencastDeviceMetrics>
) {
  await viewerMetrics.clear()
  viewerMetrics.dispose()
  await manager.setScreencastViewportInPane(PAGE_ID, guest.id, null, { restorePreset: true })
}

beforeEach(() => {
  webContentsById.clear()
  ipcEmitter.removeAllListeners()
  renderer = createMockRenderer(900)
  guest = createMockWebviewGuest(100)
  manager = new BrowserManager()
  manager.attachGuestPolicies(guest)
  expect(
    manager.registerGuest({
      browserPageId: PAGE_ID,
      webContentsId: guest.id,
      rendererWebContentsId: renderer.id
    })
  ).toBe(true)
})

afterEach(() => {
  manager.unregisterAll()
  webContentsById.clear()
  ipcEmitter.removeAllListeners()
})

it('rolls back touch emulation when a held mobile viewport fails user-agent override on a shared desktop tab', async () => {
  const viewerMetrics = await connectSizedViewer()

  let failUaOnce = true
  guest.setCdpHook((method) => {
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      return new Error('transient UA write failure')
    }
    return null
  })

  const applied = await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })
  expect(applied).toBe(false)
  expect(guest.cdpState.touchEnabled).toBe(false)
  expect(guest.cdpState.userAgent).toBe('')
  expect(guest.cdpState.deviceMetrics).toMatchObject({ width: 1024, height: 768, mobile: false })

  await disconnectSizedViewer(viewerMetrics)
  expect(guest.cdpState.deviceMetrics).toBeNull()
  expect(guest.cdpState.touchEnabled).toBe(false)
  expect(guest.cdpState.userAgent).toBe('')
})

it('disables touch on viewer disconnect when immediate touch rollback also fails transiently', async () => {
  const viewerMetrics = await connectSizedViewer()

  let failUaOnce = true
  let failTouchDisableOnce = true
  guest.setCdpHook((method, params) => {
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      return new Error('transient UA write failure')
    }
    if (
      method === 'Emulation.setTouchEmulationEnabled' &&
      params?.enabled === false &&
      failTouchDisableOnce
    ) {
      failTouchDisableOnce = false
      return new Error('transient touch rollback failure')
    }
    return null
  })

  const applied = await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })
  expect(applied).toBe(false)
  expect(failTouchDisableOnce).toBe(false)
  // Immediate rollback failed once, so touch is still enabled while viewer stays connected.
  expect(guest.cdpState.touchEnabled).toBe(true)

  await disconnectSizedViewer(viewerMetrics)
  expect(guest.cdpState.deviceMetrics).toBeNull()
  expect(guest.cdpState.touchEnabled).toBe(false)
  expect(guest.cdpState.userAgent).toBe('')
})

it('preserves a newer confirmed third-party debugger touch write across failed rollback and disconnect', async () => {
  const viewerMetrics = await connectSizedViewer()

  let failUaOnce = true
  let failTouchDisableOnce = true
  guest.setCdpHook((method, params) => {
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      return new Error('transient UA write failure')
    }
    if (
      method === 'Emulation.setTouchEmulationEnabled' &&
      params?.enabled === false &&
      failTouchDisableOnce
    ) {
      failTouchDisableOnce = false
      return new Error('transient touch rollback failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  expect(failTouchDisableOnce).toBe(false)

  // A third-party debugger explicitly confirms touch after the failed rollback.
  await sendGuestCdpCommand(
    guest,
    'Emulation.setTouchEmulationEnabled',
    { enabled: true, maxTouchPoints: 5 },
    undefined,
    { fromDebugger: true }
  )

  await disconnectSizedViewer(viewerMetrics)
  expect(guest.cdpState.deviceMetrics).toBeNull()
  expect(guest.cdpState.touchEnabled).toBe(true)
})

it('rolls back mobile user-agent override when touch fails and identity succeeds on a shared desktop tab', async () => {
  const viewerMetrics = await connectSizedViewer()

  let failTouchEnableOnce = true
  guest.setCdpHook((method, params) => {
    if (
      method === 'Emulation.setTouchEmulationEnabled' &&
      params?.enabled === true &&
      failTouchEnableOnce
    ) {
      failTouchEnableOnce = false
      return new Error('transient touch failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  expect(guest.cdpState.touchEnabled).toBe(false)
  expect(guest.cdpState.userAgent).toBe('')

  await disconnectSizedViewer(viewerMetrics)
  expect(guest.cdpState.deviceMetrics).toBeNull()
  expect(guest.cdpState.touchEnabled).toBe(false)
  expect(guest.cdpState.userAgent).toBe('')
})

it('restores mobile touch when a desktop replacement fails user-agent clearing on a shared mobile tab', async () => {
  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(true)
  expect(guest.cdpState.touchEnabled).toBe(true)
  expect(guest.cdpState.userAgent).not.toBe('')

  const viewerMetrics = await connectSizedViewer()

  let failUaClearOnce = true
  guest.setCdpHook((method, params) => {
    if (
      method === 'Emulation.setUserAgentOverride' &&
      params?.userAgent === '' &&
      failUaClearOnce
    ) {
      failUaClearOnce = false
      return new Error('transient UA clear failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, DESKTOP, { source: 'agent' })).toBe(false)
  expect(guest.cdpState.touchEnabled).toBe(true)
  expect(guest.cdpState.userAgent).not.toBe('')

  await disconnectSizedViewer(viewerMetrics)
  expect(guest.cdpState.deviceMetrics).toMatchObject({ width: 390, height: 844, mobile: true })
  expect(guest.cdpState.touchEnabled).toBe(true)
  expect(guest.cdpState.userAgent).not.toBe('')
})

it('preserves newer metrics while still rolling back touch when a non-shared mobile request fails identity', async () => {
  let failUaOnce = true
  guest.setCdpHook(async (method) => {
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      // Simulate a newer third-party metrics write confirming before the UA write rejects.
      await sendGuestCdpCommand(
        guest,
        'Emulation.setDeviceMetricsOverride',
        { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false },
        undefined,
        { fromDebugger: true }
      )
      return new Error('transient UA write failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  expect(guest.cdpState.deviceMetrics).toMatchObject({ width: 1024, height: 768, mobile: false })
  expect(guest.cdpState.touchEnabled).toBe(false)
})

it('disables stale touch on disconnect even after a newer confirmed third-party metrics write', async () => {
  const viewerMetrics = await connectSizedViewer()

  let failUaOnce = true
  let failTouchDisableCount = 0
  guest.setCdpHook(async (method, params) => {
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      return new Error('transient UA write failure')
    }
    if (method === 'Emulation.setTouchEmulationEnabled' && params?.enabled === false) {
      failTouchDisableCount += 1
      if (failTouchDisableCount === 1) {
        return new Error('transient immediate touch rollback failure')
      }
      if (failTouchDisableCount === 2) {
        // Between disconnect try 1 (which cleared metrics) and try 2, a third-party debugger writes new metrics.
        await sendGuestCdpCommand(
          guest,
          'Emulation.setDeviceMetricsOverride',
          { width: 800, height: 600, deviceScaleFactor: 1, mobile: false },
          undefined,
          { fromDebugger: true }
        )
        return new Error('transient disconnect touch failure')
      }
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  expect(failTouchDisableCount).toBe(1)
  expect(guest.cdpState.touchEnabled).toBe(true)

  await disconnectSizedViewer(viewerMetrics)
  expect(failTouchDisableCount).toBe(3)
  expect(guest.cdpState.deviceMetrics).toMatchObject({ width: 800, height: 600, mobile: false })
  expect(guest.cdpState.touchEnabled).toBe(false)
})

it('clears detachedAt after retry succeeds with preserve so later disconnects stay metrics-only', async () => {
  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(true)
  const viewerMetrics = await connectSizedViewer()

  // Simulate debugger detach while viewer holds the viewport.
  guest.debugger.detach()
  guest.debugger.attach('1.3')

  let failTouchOnce = true
  guest.setCdpHook((method, params) => {
    if (
      method === 'Emulation.setTouchEmulationEnabled' &&
      params?.enabled === true &&
      failTouchOnce
    ) {
      failTouchOnce = false
      return new Error('transient touch failure after detach')
    }
    return null
  })

  // First disconnect: try 1 restores metrics and fails touch; try 2 retries with metrics: 'preserve' and succeeds.
  await disconnectSizedViewer(viewerMetrics)
  expect(failTouchOnce).toBe(false)
  expect(guest.cdpState.touchEnabled).toBe(true)

  // A subsequent viewer connects, third-party debugger disables touch, and viewer disconnects.
  const viewerMetrics2 = await connectSizedViewer()
  await sendGuestCdpCommand(
    guest,
    'Emulation.setTouchEmulationEnabled',
    { enabled: false },
    undefined,
    { fromDebugger: true }
  )
  await disconnectSizedViewer(viewerMetrics2)
  expect(guest.cdpState.touchEnabled).toBe(false)
})

it('retries stale touch on a non-shared tab when a competing pending metrics write later rejects', async () => {
  const competing = Promise.withResolvers<Error | null>()
  let competingPromise: Promise<unknown> | null = null
  let failUaOnce = true
  let failTouchDisableOnce = true

  guest.setCdpHook((method, params) => {
    if (method === 'Emulation.setDeviceMetricsOverride' && params?.width === 800) {
      return competing.promise
    }
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      competingPromise = sendGuestCdpCommand(
        guest,
        'Emulation.setDeviceMetricsOverride',
        { width: 800, height: 600, deviceScaleFactor: 1, mobile: false },
        undefined,
        { fromDebugger: true }
      ).catch(() => {})
      return new Error('transient UA write failure')
    }
    if (
      method === 'Emulation.setTouchEmulationEnabled' &&
      params?.enabled === false &&
      failTouchDisableOnce
    ) {
      failTouchDisableOnce = false
      return new Error('transient touch rollback failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  expect(failTouchDisableOnce).toBe(false)
  expect(guest.cdpState.touchEnabled).toBe(true)

  // Competing metrics write fails, waking the deferred command retry which must also retry stale touch.
  competing.resolve(new Error('competing metrics failed'))
  await competingPromise
  await vi.waitFor(() => {
    expect(guest.cdpState.deviceMetrics).toBeNull()
    expect(guest.cdpState.touchEnabled).toBe(false)
  })
})

it('preserves stale identity rollback state across a subsequent transient viewport', async () => {
  const viewerMetrics = await connectSizedViewer()

  // Touch fails, mobile UA succeeds, and immediate UA rollback fails once -> stale.identity armed.
  let failTouchEnableOnce = true
  let failUaClearOnce = true
  guest.setCdpHook((method, params) => {
    if (
      method === 'Emulation.setTouchEmulationEnabled' &&
      params?.enabled === true &&
      failTouchEnableOnce
    ) {
      failTouchEnableOnce = false
      return new Error('transient touch failure')
    }
    if (
      method === 'Emulation.setUserAgentOverride' &&
      params?.userAgent === '' &&
      failUaClearOnce
    ) {
      failUaClearOnce = false
      return new Error('transient UA clear failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  expect(failUaClearOnce).toBe(false)
  expect(guest.cdpState.userAgent).not.toBe('')

  // Viewer clears metrics without running release yet; a transient viewport runs (does not touch UA).
  await viewerMetrics.clear()
  viewerMetrics.dispose()
  expect(
    await manager.applyTransientAgentViewport(
      { browserPageId: PAGE_ID, webContentsId: guest.id },
      DESKTOP,
      async () => {
        await sendGuestCdpCommand(guest, 'Emulation.setDeviceMetricsOverride', DESKTOP)
        await sendGuestCdpCommand(guest, 'Emulation.setTouchEmulationEnabled', { enabled: false })
      }
    )
  ).toBe(true)

  // Viewer release must still clear the stale mobile UA without clobbering the transient desktop metrics.
  await manager.setScreencastViewportInPane(PAGE_ID, guest.id, null, { restorePreset: true })
  expect(guest.cdpState.userAgent).toBe('')
  expect(guest.cdpState.deviceMetrics).toMatchObject({ width: 1280, height: 800, mobile: false })
})

it('completes disconnect release without deadlocking when stale touch fails while a metrics write is pending', async () => {
  const viewerMetrics = await connectSizedViewer()

  let failUaOnce = true
  let failTouchDisableCount = 0
  const pendingMetrics = Promise.withResolvers<Error | null>()
  guest.setCdpHook((method, params) => {
    if (method === 'Emulation.setDeviceMetricsOverride' && params?.width === 800) {
      return pendingMetrics.promise
    }
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      return new Error('transient UA write failure')
    }
    if (method === 'Emulation.setTouchEmulationEnabled' && params?.enabled === false) {
      failTouchDisableCount += 1
      if (failTouchDisableCount <= 2) {
        return new Error('transient touch rollback failure')
      }
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  expect(failTouchDisableCount).toBe(1)

  await viewerMetrics.clear()
  viewerMetrics.dispose()

  // Start a competing pending metrics write before calling release so ready() defers.
  const pendingWrite = sendGuestCdpCommand(
    guest,
    'Emulation.setDeviceMetricsOverride',
    { width: 800, height: 600, deviceScaleFactor: 1, mobile: false },
    undefined,
    { fromDebugger: true }
  ).catch(() => {})

  const releasePromise = manager.setScreencastViewportInPane(PAGE_ID, guest.id, null, {
    restorePreset: true
  })
  // Wait for disconnect try 1 to fail touch and try 2 to succeed while metrics write is still pending.
  await vi.waitFor(() => {
    expect(failTouchDisableCount).toBe(3)
    expect(guest.cdpState.touchEnabled).toBe(false)
  })

  // Now reject the pending metrics write: release must finish promptly (no 8s self-adoption deadlock).
  pendingMetrics.resolve(new Error('competing metrics rejected'))
  await pendingWrite
  expect(await releasePromise).toBe(true)
  expect(guest.cdpState.deviceMetrics).toBeNull()
  expect(guest.cdpState.touchEnabled).toBe(false)
})

it('preserves stale device UA cleanup when a later non-device retry finishes the preset', async () => {
  const viewerMetrics = await connectSizedViewer()

  // Simulate deferred setDevice: device UA written directly, then held touch fails and UA clear fails once.
  await sendGuestCdpCommand(guest, 'Emulation.setUserAgentOverride', { userAgent: 'DeviceUA/1.0' })
  let failTouchEnableOnce = true
  let failDeviceUaClearOnce = true
  guest.setCdpHook((method, params) => {
    if (
      method === 'Emulation.setTouchEmulationEnabled' &&
      params?.enabled === true &&
      failTouchEnableOnce
    ) {
      failTouchEnableOnce = false
      return new Error('transient device touch failure')
    }
    if (
      method === 'Emulation.setUserAgentOverride' &&
      params?.userAgent === '' &&
      failDeviceUaClearOnce
    ) {
      failDeviceUaClearOnce = false
      return new Error('transient device UA clear failure')
    }
    return null
  })

  expect(
    await manager.setViewportOverride(PAGE_ID, MOBILE, {
      source: 'agent',
      device: { live: false, identity: 0 }
    })
  ).toBe(false)
  expect(failDeviceUaClearOnce).toBe(false)
  expect(guest.cdpState.userAgent).toBe('DeviceUA/1.0')

  await viewerMetrics.clear()
  viewerMetrics.dispose()

  // Now a non-device held request fails with a pending competing metrics write; retry() must still clear DeviceUA.
  const competing = Promise.withResolvers<Error | null>()
  let competingPromise: Promise<unknown> | null = null
  let failDesktopUaOnce = true
  guest.setCdpHook((method, params) => {
    if (method === 'Emulation.setDeviceMetricsOverride' && params?.width === 800) {
      return competing.promise
    }
    if (method === 'Emulation.setTouchEmulationEnabled' && failDesktopUaOnce) {
      failDesktopUaOnce = false
      competingPromise = sendGuestCdpCommand(
        guest,
        'Emulation.setDeviceMetricsOverride',
        { width: 800, height: 600, deviceScaleFactor: 1, mobile: false },
        undefined,
        { fromDebugger: true }
      ).catch(() => {})
      return new Error('transient touch failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, DESKTOP, { source: 'agent' })).toBe(false)
  competing.resolve(new Error('competing metrics rejected'))
  await competingPromise
  await vi.waitFor(() => {
    expect(guest.cdpState.deviceMetrics).toBeNull()
    expect(guest.cdpState.userAgent).toBe('')
  })
})

it('retains a newer stale epoch and a mid-operation deferred touch failure across completion', async () => {
  const { markDeferredSettingFailure, recordViewportRecoveryOutcome, withDeferredSettingFailure } =
    await import('./browser-manager-viewport-recovery')
  const presets = new Map([
    [
      PAGE_ID,
      {
        guestWebContentsId: guest.id,
        requested: null,
        applied: null,
        stale: { touch: 5, identity: 5, device: true }
      }
    ]
  ])

  // An older deferred failure must not overwrite a newer per-setting epoch or its device flag.
  markDeferredSettingFailure(presets, PAGE_ID, guest, 'touch', 2)
  markDeferredSettingFailure(presets, PAGE_ID, guest, 'identity', 2, false)
  expect(presets.get(PAGE_ID)?.stale).toEqual({ touch: 5, identity: 5, device: true })

  // A deferred touch failure reported while the same op is still finishing must not be erased at completion.
  const wrapped = withDeferredSettingFailure(presets, PAGE_ID, guest, {
    rollback: { touch: 6, identity: 6, onMetricsApplied: () => {} }
  })
  wrapped.rollback?.onDeferredSettingFailure?.('touch', 6)
  recordViewportRecoveryOutcome(presets, PAGE_ID, guest, wrapped, true, true, true, true)
  expect(presets.get(PAGE_ID)?.stale).toEqual({ touch: 6 })
})

it('emits mouse touch events in mobile viewport and disables them on desktop', async () => {
  const emitCalls: (Record<string, unknown> | undefined)[] = []
  guest.setCdpHook((method, params) => {
    if (method === 'Emulation.setEmitTouchEventsForMouse') {
      emitCalls.push(params)
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(true)
  expect(await manager.setViewportOverride(PAGE_ID, DESKTOP, { source: 'agent' })).toBe(true)
  expect(emitCalls).toEqual([{ enabled: true, configuration: 'mobile' }, { enabled: false }])
})

it('rolls back mouse touch emulation even after a newer third-party touch write', async () => {
  const viewerMetrics = await connectSizedViewer()
  const emitCalls: (Record<string, unknown> | undefined)[] = []
  let failUaOnce = true
  guest.setCdpHook((method, params) => {
    if (method === 'Emulation.setEmitTouchEventsForMouse') {
      emitCalls.push(params)
    }
    if (method === 'Emulation.setUserAgentOverride' && failUaOnce) {
      failUaOnce = false
      return new Error('transient UA write failure')
    }
    return null
  })

  expect(await manager.setViewportOverride(PAGE_ID, MOBILE, { source: 'agent' })).toBe(false)
  await sendGuestCdpCommand(
    guest,
    'Emulation.setTouchEmulationEnabled',
    { enabled: true, maxTouchPoints: 5 },
    undefined,
    { fromDebugger: true }
  )
  await disconnectSizedViewer(viewerMetrics)

  expect(guest.cdpState.touchEnabled).toBe(true)
  expect(emitCalls.at(-1)).toEqual({ enabled: false })
})
