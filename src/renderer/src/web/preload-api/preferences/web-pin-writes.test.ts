// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
import { createUIStore } from '../../../store/slices/ui/ui-slice-test-harness'
import {
  normalizeStatusBarUsageWindowOverrides,
  setStatusBarUsageWindowPreference,
  type StatusBarUsageWindowOverrides
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'
import { readLocalWebUIState } from './web-ui-state'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function testEnvironment(id: string): StoredWebRuntimeEnvironment {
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

function createPinHostHarness(
  initialPins: Record<string, StatusBarUsageWindowOverrides | undefined>
) {
  const pins = { ...initialPins }
  const uiSetPayloads: { hostId: string | undefined; payload: Record<string, unknown> }[] = []
  const getGates = new Map<string, Promise<void>[]>()
  const setGates = new Map<string, Promise<void>[]>()
  const failNextSetForHost = new Set<string>()
  const getStartedForHost: string[] = []

  callRuntimeResult.mockImplementation(async (method: string, params?: unknown) => {
    const hostId = webRuntimeState.activeEnvironment?.id
    if (method === 'ui.get') {
      if (hostId) {
        getStartedForHost.push(hostId)
        const gate = getGates.get(hostId)?.shift()
        if (gate) {
          await gate
        }
      }
      const pinMap = hostId ? pins[hostId] : undefined
      return { ui: pinMap === undefined ? {} : { statusBarUsageWindowOverrides: { ...pinMap } } }
    }
    if (method === 'ui.set') {
      const payload = isRecord(params) ? { ...params } : {}
      if (hostId) {
        const gate = setGates.get(hostId)?.shift()
        if (gate) {
          await gate
        }
        if (failNextSetForHost.delete(hostId)) {
          throw new Error(`Simulated host write failure on ${hostId}`)
        }
      }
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

  const enqueueGate = (map: Map<string, Promise<void>[]>, hostId: string) => {
    let release!: () => void
    const promise = new Promise<void>((resolve) => {
      release = resolve
    })
    const list = map.get(hostId) ?? []
    list.push(promise)
    map.set(hostId, list)
    return release
  }

  return {
    pins,
    uiSetPayloads,
    getStartedForHost,
    deferGet: (hostId: string) => enqueueGate(getGates, hostId),
    deferSet: (hostId: string) => enqueueGate(setGates, hostId),
    failNextSet: (hostId: string) => {
      failNextSetForHost.add(hostId)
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

it('does not publish an earlier merge over newer queued selections', async () => {
  Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  const runtime = createPinHostHarness({ 'host-a': {} })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  Reflect.set(window, 'api', { ui })
  const store = createUIStore()
  const unsubscribe = ui.onStateChanged((next) => {
    store.getState().hydratePersistedUI(next, 'sync')
  })

  try {
    store.getState().hydratePersistedUI(await ui.get(), 'startup')

    // Defer write 1's ui.get and write 2's ui.get so we can observe state right after write 1 finishes.
    const releaseGet1 = runtime.deferGet('host-a')
    const releaseGet2 = runtime.deferGet('host-a')

    // 1. Select Claude weekly, then Codex monthly before write 1 finishes.
    store
      .getState()
      .setStatusBarUsageWindowOverrides(
        setStatusBarUsageWindowPreference(
          store.getState().statusBarUsageWindowOverrides,
          'claude',
          'weekly'
        )
      )
    await vi.waitFor(() => expect(runtime.getStartedForHost).toHaveLength(2))

    store
      .getState()
      .setStatusBarUsageWindowOverrides(
        setStatusBarUsageWindowPreference(
          store.getState().statusBarUsageWindowOverrides,
          'codex',
          'monthly'
        )
      )

    // 2. Complete write 1 while write 2 is still blocked on ui.get.
    releaseGet1()
    await vi.waitFor(() => expect(runtime.uiSetPayloads).toHaveLength(1))
    await Promise.resolve()

    // Write 1 must not clobber localStorage or notify subscribers with { claude: 'weekly' }.
    expect(store.getState().statusBarUsageWindowOverrides).toEqual({
      claude: 'weekly',
      codex: 'monthly'
    })
    expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({
      claude: 'weekly',
      codex: 'monthly'
    })

    // 3. Select Kimi session while write 2 is still pending; Codex must remain in the displayed map.
    store
      .getState()
      .setStatusBarUsageWindowOverrides(
        setStatusBarUsageWindowPreference(
          store.getState().statusBarUsageWindowOverrides,
          'kimi',
          'session'
        )
      )

    releaseGet2()
    await vi.waitFor(() => {
      expect(runtime.pins['host-a']).toEqual({
        claude: 'weekly',
        codex: 'monthly',
        kimi: 'session'
      })
    })
    expect(store.getState().statusBarUsageWindowOverrides).toEqual({
      claude: 'weekly',
      codex: 'monthly',
      kimi: 'session'
    })
    expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({
      claude: 'weekly',
      codex: 'monthly',
      kimi: 'session'
    })
    // Host writes stay strictly in queue order.
    expect(
      runtime.uiSetPayloads.map((entry) => entry.payload.statusBarUsageWindowOverrides)
    ).toEqual([
      { claude: 'weekly' },
      { claude: 'weekly', codex: 'monthly' },
      { claude: 'weekly', codex: 'monthly', kimi: 'session' }
    ])
  } finally {
    unsubscribe()
  }
})

it('retains failed provider deltas scoped to their host until a follow-up write succeeds', async () => {
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly' },
    'host-b': { claude: 'monthly', gemini: 'session' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  // Reset Claude to Auto on host A, but fail the host write.
  runtime.failNextSet('host-a')
  await ui.set({ statusBarUsageWindowOverrides: {} })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
  expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({})

  // Switching to host B must not replay host A's failed Claude reset onto host B.
  webRuntimeState.activeEnvironment = testEnvironment('host-b')
  await ui.set({ statusBarUsageWindowOverrides: { kimi: 'session' } })
  expect(runtime.pins['host-b']).toEqual({
    claude: 'monthly',
    gemini: 'session',
    kimi: 'session'
  })

  // Switching back to host A and editing Codex must preserve the earlier failed Claude reset.
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  await ui.set({
    statusBarUsageWindowOverrides: {
      claude: 'monthly',
      gemini: 'session',
      kimi: 'session',
      codex: 'monthly'
    }
  })
  expect(runtime.pins['host-a']).toEqual({ codex: 'monthly' })
  expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({ codex: 'monthly' })

  // Once the follow-up write succeeds, the failed delta is cleared and no longer clears Claude.
  runtime.pins['host-a'] = { claude: 'weekly', codex: 'monthly' }
  await ui.set({ statusBarUsageWindowOverrides: { codex: 'monthly', kimi: 'fableWeekly' } })
  expect(runtime.pins['host-a']).toEqual({
    claude: 'weekly',
    codex: 'monthly',
    kimi: 'fableWeekly'
  })
})

it('preserves a failed same-host reset on follow-up edits and clears failed deltas on hydration', async () => {
  const runtime = createPinHostHarness({ 'host-a': { claude: 'weekly' } })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  // Same-host failed reset followed by another provider edit must not resurrect Claude weekly.
  runtime.failNextSet('host-a')
  await ui.set({ statusBarUsageWindowOverrides: {} })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })

  await ui.set({ statusBarUsageWindowOverrides: { codex: 'monthly' } })
  expect(runtime.pins['host-a']).toEqual({ codex: 'monthly' })
  expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({ codex: 'monthly' })

  // Explicit hydration supersedes any prior failed delta for that host.
  runtime.failNextSet('host-a')
  await ui.set({ statusBarUsageWindowOverrides: {} })
  expect(runtime.pins['host-a']).toEqual({ codex: 'monthly' })

  await ui.get()
  await ui.set({ statusBarUsageWindowOverrides: { codex: 'monthly', kimi: 'session' } })
  expect(runtime.pins['host-a']).toEqual({ codex: 'monthly', kimi: 'session' })
})

it('serializes pin writes per host so a stalled host read does not block another host', async () => {
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly' },
    'host-b': { gemini: 'session' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  const releaseHostAGet = runtime.deferGet('host-a')
  const hostAWrite = ui.set({ statusBarUsageWindowOverrides: { claude: 'monthly' } })
  await vi.waitFor(() =>
    expect(runtime.getStartedForHost.filter((id) => id === 'host-a')).toHaveLength(2)
  )

  // Switch to host B while host A's pre-write ui.get is still hung.
  webRuntimeState.activeEnvironment = testEnvironment('host-b')
  await ui.set({ statusBarUsageWindowOverrides: { claude: 'monthly', codex: 'session' } })

  // Host B's write must complete immediately without waiting for host A.
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session', codex: 'session' })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })

  releaseHostAGet()
  await hostAWrite
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session', codex: 'session' })
})

it('persists non-pin fields at entry and keeps them scoped to the original host on switch', async () => {
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly' },
    'host-b': { gemini: 'session' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  const releaseHostAGet = runtime.deferGet('host-a')
  const combinedWrite = ui.set({
    statusBarUsageWindowOverrides: { claude: 'monthly' },
    statusBarVisible: false
  })

  // Both fields must persist locally at entry before the pin pre-write read completes.
  expect(readLocalWebUIState().statusBarVisible).toBe(false)
  expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({ claude: 'monthly' })

  await vi.waitFor(() =>
    expect(runtime.getStartedForHost.filter((id) => id === 'host-a')).toHaveLength(2)
  )
  // Switch to host B while host A's pin read is in flight.
  webRuntimeState.activeEnvironment = testEnvironment('host-b')
  releaseHostAGet()
  await combinedWrite

  // Non-pin field was routed to host A; neither field leaked to host B.
  expect(runtime.uiSetPayloads).toEqual([
    { hostId: 'host-a', payload: { statusBarVisible: false } }
  ])
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })

  // Returning to host A without hydration retains and replays the unsent pin delta on host A.
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  await ui.set({ statusBarUsageWindowOverrides: { claude: 'monthly' } })
  expect(runtime.pins['host-a']).toEqual({ claude: 'monthly' })
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })
})

it('publishes a committed pin write even if a concurrent ui.get() hydrated stale host pins', async () => {
  Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  const runtime = createPinHostHarness({ 'host-a': { claude: 'weekly' } })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  Reflect.set(window, 'api', { ui })
  const store = createUIStore()
  const unsubscribe = ui.onStateChanged((next) => {
    store.getState().hydratePersistedUI(next, 'sync')
  })

  try {
    store.getState().hydratePersistedUI(await ui.get(), 'startup')
    expect(store.getState().statusBarUsageWindowOverrides).toEqual({ claude: 'weekly' })

    // 1. Reset Claude to Auto while the pin write's pre-write ui.get stays pending.
    const releasePinRead = runtime.deferGet('host-a')
    store
      .getState()
      .setStatusBarUsageWindowOverrides(
        setStatusBarUsageWindowPreference(
          store.getState().statusBarUsageWindowOverrides,
          'claude',
          'auto'
        )
      )
    await vi.waitFor(() => expect(runtime.getStartedForHost).toHaveLength(2))

    // 2. A concurrent ui.get() hydration returns the pre-write host value and restores weekly.
    store.getState().hydratePersistedUI(await ui.get(), 'sync')
    expect(store.getState().statusBarUsageWindowOverrides).toEqual({ claude: 'weekly' })
    expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({ claude: 'weekly' })

    // 3. Once the pending pin write commits {}, it must publish and reconcile local state + store.
    releasePinRead()
    await vi.waitFor(() => {
      expect(runtime.pins['host-a']).toEqual({})
      expect(store.getState().statusBarUsageWindowOverrides).toEqual({})
      expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({})
    })
  } finally {
    unsubscribe()
  }
})

it('retains a failed pin delta under its original host key even if the active host switched before failure', async () => {
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly' },
    'host-b': { gemini: 'session' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  // Start resetting Claude on host A, defer its ui.set, switch to host B, then fail host A's write.
  const releaseHostASet = runtime.deferSet('host-a')
  runtime.failNextSet('host-a')
  const failedWrite = ui.set({ statusBarUsageWindowOverrides: {} })
  await vi.waitFor(() =>
    expect(runtime.getStartedForHost.filter((id) => id === 'host-a')).toHaveLength(2)
  )
  // Let applyToHost advance past ui.get into sendHostUiSet before switching to host B.
  await Promise.resolve()
  await Promise.resolve()
  webRuntimeState.activeEnvironment = testEnvironment('host-b')
  releaseHostASet()
  await failedWrite

  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })

  // Repeating the reset after switching back to host A (no hydration) must retry and clear Claude.
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  await ui.set({ statusBarUsageWindowOverrides: {} })
  expect(runtime.pins['host-a']).toEqual({})
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })
})
