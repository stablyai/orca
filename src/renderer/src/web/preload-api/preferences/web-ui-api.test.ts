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

it('saves the quota window locally without breaking a mixed write to an older host', async () => {
  let hostWidth = 240
  callRuntimeResult.mockImplementation(async (method, params) => {
    if (method === 'ui.set') {
      if ('usageQuotaWindow' in params) {
        throw new Error('Unrecognized UI preference')
      }
      hostWidth = params.sidebarWidth
    }
    return { ui: { sidebarWidth: hostWidth } }
  })
  const ui = createWebUiApi()

  await ui.setWithAck?.({ usageQuotaWindow: 'weekly', sidebarWidth: 320 })

  expect(await createWebUiApi().get()).toMatchObject({
    usageQuotaWindow: 'weekly',
    sidebarWidth: 320
  })
  expect(hostWidth).toBe(320)
})

it('settles a browser-only choice while the host is unreachable, but still reports lost host writes', async () => {
  callRuntimeResult.mockRejectedValue(new Error('offline'))
  const ui = createWebUiApi()

  await ui.setWithAck?.({ usageQuotaWindow: 'weekly' })

  expect(await createWebUiApi().get()).toMatchObject({ usageQuotaWindow: 'weekly' })
  await expect(ui.setWithAck?.({ sidebarWidth: 320 })).rejects.toThrow('offline')
  await expect(ui.setWithAck?.({ explorerDisplayRootByWorktree: { a: '/b' } })).rejects.toThrow()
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
