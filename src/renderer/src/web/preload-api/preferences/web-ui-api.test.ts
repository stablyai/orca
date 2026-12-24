// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import * as z from 'zod'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
import { withFallback } from '../web-fallback-api'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { createUIStore } from '../../../store/slices/ui/ui-slice-test-harness'
import {
  omitUndefinedValues,
  tolerateUnknownValues
} from '../../../../../shared/rpc-contract/client-ui/ui-update-value-tolerance-params'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import {
  normalizeStatusBarUsageWindowOverrides,
  setStatusBarUsageWindowPreference,
  type StatusBarUsageWindowOverrides
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'

const V1_4_316_STATUS_BAR_ITEMS = [
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek',
  'ssh',
  'resource-usage',
  'ports',
  'git-blame'
] as const

const V1_4_316_STATUS_BAR_FLAGS = {
  _portsStatusBarDefaultAdded: true,
  _kimiStatusBarDefaultAdded: true,
  _minimaxStatusBarDefaultAdded: true,
  _antigravityStatusBarDefaultRestored: true,
  _grokStatusBarDefaultAdded: true,
  _cursorStatusBarDefaultAdded: true,
  _copilotStatusBarDefaultAdded: true,
  _zcodeStatusBarDefaultAdded: true,
  _museStatusBarDefaultAdded: true,
  _deepseekStatusBarDefaultAdded: true,
  _gitBlameStatusBarDefaultAdded: true
} as const

function createOlderHostRuntime(options?: {
  initialItems?: string[]
  initialFlags?: Record<string, boolean>
  strictRejectEnum?: boolean
}) {
  let hostItems = [...(options?.initialItems ?? V1_4_316_STATUS_BAR_ITEMS)]
  const hostFlags: Record<string, boolean> = {
    ...(options?.initialFlags ?? V1_4_316_STATUS_BAR_FLAGS)
  }
  const fields = {
    statusBarItems: z.array(z.enum(V1_4_316_STATUS_BAR_ITEMS)).optional(),
    _portsStatusBarDefaultAdded: z.boolean().optional(),
    _kimiStatusBarDefaultAdded: z.boolean().optional(),
    _minimaxStatusBarDefaultAdded: z.boolean().optional(),
    _antigravityStatusBarDefaultAdded: z.boolean().optional(),
    _antigravityStatusBarDefaultRestored: z.boolean().optional(),
    _grokStatusBarDefaultAdded: z.boolean().optional(),
    _cursorStatusBarDefaultAdded: z.boolean().optional(),
    _copilotStatusBarDefaultAdded: z.boolean().optional(),
    _zcodeStatusBarDefaultAdded: z.boolean().optional(),
    _museStatusBarDefaultAdded: z.boolean().optional(),
    _deepseekStatusBarDefaultAdded: z.boolean().optional(),
    _gitBlameStatusBarDefaultAdded: z.boolean().optional(),
    statusBarVisible: z.boolean().optional()
  }
  const uiSetSchema = options?.strictRejectEnum
    ? z.object(fields).strict()
    : z.object(tolerateUnknownValues(fields)).strict().transform(omitUndefinedValues)

  return {
    getHostItems: () => [...hostItems],
    handle: async (method: string, params?: unknown) => {
      if (method === 'ui.get') {
        return { ui: { statusBarItems: [...hostItems], ...hostFlags } }
      }
      if (method === 'ui.set') {
        const parsed = uiSetSchema.safeParse(params ?? {})
        if (!parsed.success) {
          throw new RuntimeRpcCallError({
            id: 'test-rpc-id',
            ok: false,
            error: {
              code: 'invalid_argument',
              message: parsed.error.issues.map((issue) => issue.message).join('; ')
            }
          })
        }
        if (parsed.data.statusBarItems !== undefined) {
          hostItems = [...parsed.data.statusBarItems]
          Object.assign(hostFlags, V1_4_316_STATUS_BAR_FLAGS)
        }
        return { ui: { statusBarItems: [...hostItems], ...hostFlags } }
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    }
  }
}

afterEach(() => {
  webRuntimeState.activeEnvironment = null
  callRuntimeResult.mockReset()
  window.localStorage.clear()
  Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  Reflect.deleteProperty(window, 'api')
})

it("keeps a paired browser's UI zoom in the browser", async () => {
  // An older host still echoes its own zoom on ui.get.
  callRuntimeResult.mockResolvedValue({ ui: { uiZoomLevel: 0 } })
  const ui = createWebUiApi()

  await ui.set({ uiZoomLevel: 2, editorFontZoomLevel: 1 })
  expect(callRuntimeResult).toHaveBeenCalledWith('ui.set', { editorFontZoomLevel: 1 }, 15_000)

  await ui.get()
  expect(ui.getZoomLevel()).toBe(2)
})

it("reports a paired browser tab's focus changes as window activity", async () => {
  const ui = createWebUiApi()
  const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const seen: boolean[] = []
  const unsubscribe = ui.onWindowActiveChanged((active) => seen.push(active))
  try {
    await expect(ui.isWindowActive()).resolves.toBe(true)
    hasFocus.mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    hasFocus.mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    unsubscribe()
    window.dispatchEvent(new Event('blur'))
    expect(seen).toEqual([false, true])
  } finally {
    hasFocus.mockRestore()
  }
})

it('leaves desktop-only native window-shown hooks undefined through withFallback', () => {
  const ui = withFallback({ ui: createWebUiApi() }, []).ui

  expect(ui.isWindowShown).toBeUndefined()
  expect(ui.onWindowShownChanged).toBeUndefined()
})

it('persists status-bar toggles across reload when a paired web viewer connects to an older host', async () => {
  Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  const olderHost = createOlderHostRuntime()
  callRuntimeResult.mockImplementation((method: string, params?: unknown) =>
    olderHost.handle(method, params)
  )

  const ui = createWebUiApi()
  Reflect.set(window, 'api', { ui })
  const store = createUIStore()

  store.getState().hydratePersistedUI(await ui.get(), 'startup')
  // Wait for any async startup ui.set side effect (e.g. legacy default-on backfill) to settle.
  await Promise.resolve()
  await Promise.resolve()

  expect(store.getState().statusBarItems).toContain('ports')
  expect(store.getState().statusBarItems).not.toContain('mistral-vibe')

  store.getState().toggleStatusBarItem('ports')
  await vi.waitFor(() => {
    expect(olderHost.getHostItems()).not.toContain('ports')
  })

  // Reload against the same older host: Ports must remain off.
  const reloadedUi = createWebUiApi()
  const reloadedStore = createUIStore()
  reloadedStore.getState().hydratePersistedUI(await reloadedUi.get(), 'startup')
  expect(reloadedStore.getState().statusBarItems).not.toContain('ports')
})

it('persists Ports toggles even when an older-host viewer still has mistral-vibe selected', async () => {
  const olderHost = createOlderHostRuntime()
  callRuntimeResult.mockImplementation((method: string, params?: unknown) =>
    olderHost.handle(method, params)
  )

  const ui = createWebUiApi()
  await ui.get()

  // Turn Ports off while leaving mistral-vibe in statusBarItems.
  const withoutPortsWithVibe: StatusBarItem[] = [
    ...V1_4_316_STATUS_BAR_ITEMS.filter((item) => item !== 'ports'),
    'mistral-vibe'
  ]
  await ui.set({ statusBarItems: withoutPortsWithVibe })
  expect(olderHost.getHostItems()).not.toContain('ports')

  // Reload confirms Ports stays off.
  const afterOff = await createWebUiApi().get()
  expect(afterOff.statusBarItems).not.toContain('ports')

  // Turn Ports back on while mistral-vibe is still present: older host still accepts Ports.
  await ui.set({ statusBarItems: [...withoutPortsWithVibe, 'ports'] })
  expect(olderHost.getHostItems()).toContain('ports')

  // Sending only an unsupported item must not fall back to [] and clear the older host's list.
  await ui.set({ statusBarItems: ['mistral-vibe'] })
  expect(olderHost.getHostItems()).toContain('ports')
})

it('recovers status-bar toggles on pre-tolerance strict hosts and downgraded hosts', async () => {
  // 1. Pre-tolerance older host that throws invalid_argument on unknown enum or flag.
  const strictOlderHost = createOlderHostRuntime({ strictRejectEnum: true })
  callRuntimeResult.mockImplementation((method: string, params?: unknown) =>
    strictOlderHost.handle(method, params)
  )
  const strictUi = createWebUiApi()
  await strictUi.get()
  await strictUi.set({
    statusBarItems: [
      ...V1_4_316_STATUS_BAR_ITEMS.filter((item) => item !== 'ports'),
      'mistral-vibe'
    ],
    _mistralVibeStatusBarDefaultAdded: true
  })
  expect(strictOlderHost.getHostItems()).not.toContain('ports')

  // 2. Downgraded v1.4.316 host whose persisted JSON still carries stale mistral-vibe + flag.
  const downgradedHost = createOlderHostRuntime({
    initialItems: [...V1_4_316_STATUS_BAR_ITEMS, 'mistral-vibe'],
    initialFlags: { ...V1_4_316_STATUS_BAR_FLAGS, _mistralVibeStatusBarDefaultAdded: true }
  })
  callRuntimeResult.mockImplementation((method: string, params?: unknown) =>
    downgradedHost.handle(method, params)
  )
  const downgradedUi = createWebUiApi()
  await downgradedUi.get()
  await downgradedUi.set({
    statusBarItems: [
      ...V1_4_316_STATUS_BAR_ITEMS.filter((item) => item !== 'ports'),
      'mistral-vibe'
    ]
  })
  expect(downgradedHost.getHostItems()).not.toContain('ports')
})

it('preserves same-version mistral-vibe and Ports persistence in a single ui.set call', async () => {
  let hostItems: StatusBarItem[] = [...V1_4_316_STATUS_BAR_ITEMS, 'mistral-vibe']
  callRuntimeResult.mockImplementation(async (method: string, params?: unknown) => {
    if (method === 'ui.get') {
      return {
        ui: {
          statusBarItems: [...hostItems],
          ...V1_4_316_STATUS_BAR_FLAGS,
          _mistralVibeStatusBarDefaultAdded: true
        }
      }
    }
    if (method === 'ui.set') {
      const next =
        typeof params === 'object' &&
        params !== null &&
        'statusBarItems' in params &&
        Array.isArray(params.statusBarItems)
          ? params.statusBarItems.filter((item): item is StatusBarItem => typeof item === 'string')
          : undefined
      if (next) {
        hostItems = [...next]
      }
      return {
        ui: {
          statusBarItems: [...hostItems],
          ...V1_4_316_STATUS_BAR_FLAGS,
          _mistralVibeStatusBarDefaultAdded: true
        }
      }
    }
    throw new Error(`Unexpected RPC method: ${method}`)
  })

  const ui = createWebUiApi()
  await ui.get()
  callRuntimeResult.mockClear()

  const updated = hostItems.filter((item) => item !== 'ports')
  await ui.set({ statusBarItems: updated })

  expect(callRuntimeResult).toHaveBeenCalledTimes(1)
  expect(hostItems).toContain('mistral-vibe')
  expect(hostItems).not.toContain('ports')
})

it('does not peel supported items when an element-wise filtering host drops an unknown future item', async () => {
  const knownByHost = new Set<string>(['claude', 'gemini', 'copilot', 'deepseek', 'ports'])
  let hostItems = ['claude', 'copilot', 'deepseek']
  callRuntimeResult.mockImplementation(async (method: string, params?: unknown) => {
    if (method === 'ui.get') {
      return { ui: { statusBarItems: [...hostItems], ...V1_4_316_STATUS_BAR_FLAGS } }
    }
    if (method === 'ui.set') {
      const incoming =
        typeof params === 'object' &&
        params !== null &&
        'statusBarItems' in params &&
        Array.isArray(params.statusBarItems)
          ? params.statusBarItems.filter(
              (item): item is string => typeof item === 'string' && knownByHost.has(item)
            )
          : undefined
      if (incoming) {
        hostItems = incoming
      }
      return { ui: { statusBarItems: [...hostItems], ...V1_4_316_STATUS_BAR_FLAGS } }
    }
    throw new Error(`Unexpected RPC method: ${method}`)
  })

  // Case A: ui.set before ui.get (empty capability cache) with an unknown future item.
  const coldUi = createWebUiApi()
  const payloadWithFuture: StatusBarItem[] = [
    'claude',
    'gemini',
    'copilot',
    'deepseek',
    'ports',
    // Simulate a future status bar item unknown to the connected host.
    'mistral-vibe'
  ]
  await coldUi.set({ statusBarItems: payloadWithFuture })
  expect(hostItems).toEqual(['claude', 'gemini', 'copilot', 'deepseek', 'ports'])
  expect(callRuntimeResult).toHaveBeenCalledTimes(1)

  // Case B: gemini was off at ui.get (not in observedItems and has no default-on flag), then toggled on alongside an unknown item.
  hostItems = ['claude', 'ports']
  callRuntimeResult.mockClear()
  const warmUi = createWebUiApi()
  await warmUi.get()
  callRuntimeResult.mockClear()
  await warmUi.set({ statusBarItems: ['claude', 'gemini', 'ports', 'mistral-vibe'] })
  expect(hostItems).toEqual(['claude', 'gemini', 'ports'])
  expect(callRuntimeResult).toHaveBeenCalledTimes(1)
})

it('does not let a concurrent flag-only write cancel an in-flight statusBarItems retry', async () => {
  const olderHost = createOlderHostRuntime()
  const firstWriteGate = Promise.withResolvers<void>()
  let firstStatusBarWriteStarted = false

  callRuntimeResult.mockImplementation(async (method: string, params?: unknown) => {
    if (
      method === 'ui.set' &&
      !firstStatusBarWriteStarted &&
      typeof params === 'object' &&
      params !== null &&
      'statusBarItems' in params
    ) {
      firstStatusBarWriteStarted = true
      await firstWriteGate.promise
    }
    return olderHost.handle(method, params)
  })

  const ui = createWebUiApi()
  await ui.get()

  const statusBarWrite = ui.set({
    statusBarItems: [
      ...V1_4_316_STATUS_BAR_ITEMS.filter((item) => item !== 'ports'),
      'mistral-vibe'
    ]
  })
  const flagOnlyWrite = ui.set({
    _mistralVibeStatusBarDefaultAdded: true,
    statusBarVisible: false
  })
  firstWriteGate.resolve()
  await Promise.all([statusBarWrite, flagOnlyWrite])

  expect(olderHost.getHostItems()).not.toContain('ports')
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pinTestEnvironment(id: string): StoredWebRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 1,
    lastUsedAt: null,
    runtimeId: null,
    preferredEndpointId: 'ep-1',
    endpoints: [
      {
        id: 'ep-1',
        kind: 'websocket',
        label: 'local',
        endpoint: 'ws://127.0.0.1:4000',
        deviceToken: 'token',
        publicKeyB64: 'pk'
      }
    ]
  }
}

function createPinHostRuntime(
  initialPins: Record<string, StatusBarUsageWindowOverrides | undefined>
) {
  const pins = { ...initialPins }
  const uiSetPayloads: { hostId: string | undefined; payload: Record<string, unknown> }[] = []
  let delayNextGet: Promise<void> | undefined

  callRuntimeResult.mockImplementation(async (method: string, params?: unknown) => {
    const hostId = webRuntimeState.activeEnvironment?.id
    if (method === 'ui.get') {
      const gate = delayNextGet
      delayNextGet = undefined
      if (gate) {
        await gate
      }
      const pinMap = hostId ? pins[hostId] : undefined
      return { ui: pinMap === undefined ? {} : { statusBarUsageWindowOverrides: { ...pinMap } } }
    }
    if (method === 'ui.set') {
      const payload = isRecord(params) ? { ...params } : {}
      uiSetPayloads.push({ hostId, payload })
      if (hostId && payload.statusBarUsageWindowOverrides !== undefined) {
        pins[hostId] = normalizeStatusBarUsageWindowOverrides(payload.statusBarUsageWindowOverrides)
      }
      const currentPins = hostId ? pins[hostId] : undefined
      return {
        ui: currentPins === undefined ? {} : { statusBarUsageWindowOverrides: { ...currentPins } }
      }
    }
    throw new Error(`Unexpected RPC method: ${method}`)
  })

  return {
    pins,
    uiSetPayloads,
    deferNextGet: () => {
      let release!: () => void
      delayNextGet = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    }
  }
}

it('does not copy previous host pins onto a new host before the pin map refreshes after host switch', async () => {
  Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  const runtime = createPinHostRuntime({
    'host-a': { claude: 'weekly', codex: 'monthly' },
    'host-b': { gemini: 'session' }
  })
  webRuntimeState.activeEnvironment = pinTestEnvironment('host-a')
  const ui = createWebUiApi()
  Reflect.set(window, 'api', { ui })
  const store = createUIStore()
  const unsubscribe = ui.onStateChanged((next) => {
    store.getState().hydratePersistedUI(next, 'sync')
  })
  try {
    store.getState().hydratePersistedUI(await ui.get(), 'startup')
    expect(store.getState().statusBarUsageWindowOverrides).toEqual({
      claude: 'weekly',
      codex: 'monthly'
    })

    // Switch paired host without re-running ui.get; the store still shows host A's pin map.
    webRuntimeState.activeEnvironment = pinTestEnvironment('host-b')
    store
      .getState()
      .setStatusBarUsageWindowOverrides(
        setStatusBarUsageWindowPreference(
          store.getState().statusBarUsageWindowOverrides,
          'kimi',
          'fableWeekly'
        )
      )

    await vi.waitFor(() => {
      expect(runtime.pins['host-b']).toEqual({ gemini: 'session', kimi: 'fableWeekly' })
    })
    expect(runtime.pins['host-a']).toEqual({ claude: 'weekly', codex: 'monthly' })
    await vi.waitFor(() => {
      expect(store.getState().statusBarUsageWindowOverrides).toEqual({
        gemini: 'session',
        kimi: 'fableWeekly'
      })
    })

    // A follow-up edit on the same host merges per provider and preserves host B's own pins.
    store
      .getState()
      .setStatusBarUsageWindowOverrides(
        setStatusBarUsageWindowPreference(
          store.getState().statusBarUsageWindowOverrides,
          'claude',
          'auto'
        )
      )
    await vi.waitFor(() => {
      expect(runtime.pins['host-b']).toEqual({ gemini: 'session', kimi: 'fableWeekly' })
      expect(store.getState().statusBarUsageWindowOverrides).toEqual({
        gemini: 'session',
        kimi: 'fableWeekly'
      })
    })
    const pinWrites = runtime.uiSetPayloads.filter((entry) => entry.hostId === 'host-b')
    expect(pinWrites.at(-1)?.payload.statusBarUsageWindowOverrides).toEqual({
      gemini: 'session',
      kimi: 'fableWeekly'
    })
  } finally {
    unsubscribe()
  }
})

it('applies per-key pin resets without dropping the destination host other pins', async () => {
  const runtime = createPinHostRuntime({
    'host-a': { claude: 'weekly' },
    'host-b': { claude: 'monthly', codex: 'session' }
  })
  webRuntimeState.activeEnvironment = pinTestEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  // User resets claude to auto while the stale map shows host A's claude pin.
  webRuntimeState.activeEnvironment = pinTestEnvironment('host-b')
  await ui.set({ statusBarUsageWindowOverrides: {} })
  expect(runtime.pins['host-b']).toEqual({ codex: 'session' })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
})

it('drops a pending pin write when the active host changes during the pre-write read', async () => {
  const runtime = createPinHostRuntime({
    'host-a': { claude: 'weekly' },
    'host-b': { gemini: 'session' },
    'host-c': { codex: 'monthly' }
  })
  webRuntimeState.activeEnvironment = pinTestEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  webRuntimeState.activeEnvironment = pinTestEnvironment('host-b')
  callRuntimeResult.mockClear()
  const release = runtime.deferNextGet()
  const writePromise = ui.set({
    statusBarUsageWindowOverrides: { claude: 'weekly', kimi: 'session' }
  })
  // Allow queued write to reach its ui.get call before switching to host C.
  await vi.waitFor(() =>
    expect(callRuntimeResult).toHaveBeenCalledWith('ui.get', undefined, 15_000)
  )
  webRuntimeState.activeEnvironment = pinTestEnvironment('host-c')
  release()
  await writePromise

  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })
  expect(runtime.pins['host-c']).toEqual({ codex: 'monthly' })
  expect(
    runtime.uiSetPayloads.some((entry) => entry.payload.statusBarUsageWindowOverrides !== undefined)
  ).toBe(false)
})

it('keeps pins browser-local when the paired host predates pin map persistence', async () => {
  const runtime = createPinHostRuntime({ 'legacy-host': undefined })
  webRuntimeState.activeEnvironment = pinTestEnvironment('legacy-host')
  const ui = createWebUiApi()
  await ui.get()
  await ui.set({ statusBarUsageWindowOverrides: { claude: 'weekly' } })

  const reloadedUi = createWebUiApi()
  expect((await reloadedUi.get()).statusBarUsageWindowOverrides).toEqual({ claude: 'weekly' })
  expect(runtime.uiSetPayloads).toHaveLength(0)
})
