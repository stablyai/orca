// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import {
  normalizeStatusBarUsageWindowOverrides,
  setStatusBarUsageWindowPreference,
  type StatusBarUsageWindowOverrides
} from '#shared/status-bar/status-bar-usage-window-preference'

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
  initialPins: Record<string, StatusBarUsageWindowOverrides | undefined>,
  options: {
    patchCapable?: boolean
    beforePatchReject?: (hostId: string | undefined) => void | Promise<void>
  } = {}
) {
  const patchCapable = options.patchCapable ?? true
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
      if (!patchCapable && payload.statusBarUsageWindowOverridesPatch !== undefined) {
        await options.beforePatchReject?.(hostId)
        throw Object.assign(new Error('Unrecognized key statusBarUsageWindowOverridesPatch'), {
          code: 'invalid_argument'
        })
      }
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
      } else if (hostId && isRecord(payload.statusBarUsageWindowOverridesPatch)) {
        const next: Record<string, unknown> = { ...pins[hostId] }
        for (const [provider, value] of Object.entries(
          payload.statusBarUsageWindowOverridesPatch
        )) {
          if (typeof value === 'string') {
            next[provider] = value
          } else if (value === null) {
            delete next[provider]
          }
        }
        pins[hostId] = normalizeStatusBarUsageWindowOverrides(next)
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
  const store = createTestStore()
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
      runtime.uiSetPayloads.map((entry) => entry.payload.statusBarUsageWindowOverridesPatch)
    ).toEqual([{ claude: 'weekly' }, { codex: 'monthly' }, { kimi: 'session' }])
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
  const store = createTestStore()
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

    // 2. A concurrent ui.get() hydration returns the pre-write host value, but pending local Auto wins.
    store.getState().hydratePersistedUI(await ui.get(), 'sync')
    expect(store.getState().statusBarUsageWindowOverrides).toEqual({})
    expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({})

    // 3. Once the pending pin write commits {}, host, store, and local state all agree on {}.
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

it('tracks write generations per host so an edit on host B does not block host A publication', async () => {
  Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly' },
    'host-b': { gemini: 'session' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  Reflect.set(window, 'api', { ui })
  const store = createTestStore()
  const unsubscribe = ui.onStateChanged((next) => {
    store.getState().hydratePersistedUI(next, 'sync')
  })

  try {
    store.getState().hydratePersistedUI(await ui.get(), 'startup')

    // 1. On host A, reset Claude to Auto while keeping its pre-write ui.get pending.
    const releaseHostARead = runtime.deferGet('host-a')
    store
      .getState()
      .setStatusBarUsageWindowOverrides(
        setStatusBarUsageWindowPreference(
          store.getState().statusBarUsageWindowOverrides,
          'claude',
          'auto'
        )
      )
    await vi.waitFor(() =>
      expect(runtime.getStartedForHost.filter((id) => id === 'host-a')).toHaveLength(2)
    )

    // 2. Switch to host B and edit a pin there (increments host B's generation only).
    webRuntimeState.activeEnvironment = testEnvironment('host-b')
    await ui.set({ statusBarUsageWindowOverrides: { kimi: 'session' } })
    expect(runtime.pins['host-b']).toEqual({ gemini: 'session', kimi: 'session' })

    // 3. Return to host A and hydrate its still-current Weekly value.
    webRuntimeState.activeEnvironment = testEnvironment('host-a')
    store.getState().hydratePersistedUI(await ui.get(), 'sync')
    expect(store.getState().statusBarUsageWindowOverrides).toEqual({ claude: 'weekly' })

    // 4. Complete host A's pending reset; it must still publish Auto to localStorage and subscribers.
    releaseHostARead()
    await vi.waitFor(() => {
      expect(runtime.pins['host-a']).toEqual({})
      expect(store.getState().statusBarUsageWindowOverrides).toEqual({})
      expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({})
    })
  } finally {
    unsubscribe()
  }
})

it('ignores a stale ui.get() snapshot after a newer pin reset commits mid-read', async () => {
  const runtime = createPinHostHarness({ 'host-a': { claude: 'weekly' } })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  // Start a ui.get() that will resolve with stale { claude: 'weekly' } after a newer reset commits.
  const releaseStaleGet = runtime.deferGet('host-a')
  const staleHydration = ui.get()
  await vi.waitFor(() =>
    expect(runtime.getStartedForHost.filter((id) => id === 'host-a')).toHaveLength(2)
  )

  // Reset Claude to Auto and commit while the earlier ui.get() is still paused.
  await ui.set({ statusBarUsageWindowOverrides: {} })
  expect(runtime.pins['host-a']).toEqual({})

  // Release the stale ui.get() after making the host appear stale for that older read.
  runtime.pins['host-a'] = { claude: 'weekly' }
  releaseStaleGet()
  const hydrated = await staleHydration

  // Stale hydration must not overwrite localStorage or lastRendered with Weekly.
  expect(hydrated.statusBarUsageWindowOverrides).toEqual({})
  expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({})

  // Re-selecting Weekly later must still produce a non-empty diff and write to the host.
  runtime.pins['host-a'] = {}
  await ui.set({ statusBarUsageWindowOverrides: { claude: 'weekly' } })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
})

it('does not drop an explicit reset to Auto when a concurrent ui.get() reads stale Auto while a pin write is pending', async () => {
  const runtime = createPinHostHarness({ 'host-a': {} })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  // 1. Select Claude weekly, keeping its pre-write ui.get pending.
  const releaseFirstRead = runtime.deferGet('host-a')
  const firstWrite = ui.set({ statusBarUsageWindowOverrides: { claude: 'weekly' } })
  await vi.waitFor(() =>
    expect(runtime.getStartedForHost.filter((id) => id === 'host-a')).toHaveLength(2)
  )

  // 2. Concurrent ui.get() reads the pre-write empty host map; must not reset lastRendered to {}.
  const hydrated = await ui.get()
  expect(hydrated.statusBarUsageWindowOverrides).toEqual({ claude: 'weekly' })

  // 3. User explicitly resets Claude back to Auto while write 1 is still pending.
  const resetWrite = ui.set({ statusBarUsageWindowOverrides: {} })
  releaseFirstRead()
  await Promise.all([firstWrite, resetWrite])

  // Host and local state must both end up cleared to Auto, not restored to Weekly.
  expect(runtime.pins['host-a']).toEqual({})
  expect(readLocalWebUIState().statusBarUsageWindowOverrides).toEqual({})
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

it('does not copy previous host pins onto a new host before the pin map refreshes after host switch', async () => {
  Reflect.set(window, '__ORCA_WEB_CLIENT__', true)
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly', codex: 'monthly' },
    'host-b': { gemini: 'session' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  Reflect.set(window, 'api', { ui })
  const store = createTestStore()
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
    webRuntimeState.activeEnvironment = testEnvironment('host-b')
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
    expect(pinWrites.at(-1)?.payload.statusBarUsageWindowOverridesPatch).toEqual({
      kimi: 'fableWeekly'
    })
  } finally {
    unsubscribe()
  }
})

it('applies per-key pin resets without dropping the destination host other pins', async () => {
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly' },
    'host-b': { claude: 'monthly', codex: 'session' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  // User resets claude to auto while the stale map shows host A's claude pin.
  webRuntimeState.activeEnvironment = testEnvironment('host-b')
  await ui.set({ statusBarUsageWindowOverrides: {} })
  expect(runtime.pins['host-b']).toEqual({ codex: 'session' })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
})

it('drops a pending pin write when the active host changes during the pre-write read', async () => {
  const runtime = createPinHostHarness({
    'host-a': { claude: 'weekly' },
    'host-b': { gemini: 'session' },
    'host-c': { codex: 'monthly' }
  })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  webRuntimeState.activeEnvironment = testEnvironment('host-b')
  callRuntimeResult.mockClear()
  const release = runtime.deferGet('host-b')
  const writePromise = ui.set({
    statusBarUsageWindowOverrides: { claude: 'weekly', kimi: 'session' }
  })
  // Allow queued write to reach its ui.get call before switching to host C.
  await vi.waitFor(() =>
    expect(callRuntimeResult).toHaveBeenCalledWith('ui.get', undefined, 15_000)
  )
  webRuntimeState.activeEnvironment = testEnvironment('host-c')
  release()
  await writePromise

  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })
  expect(runtime.pins['host-c']).toEqual({ codex: 'monthly' })
  expect(
    runtime.uiSetPayloads.some((entry) => entry.payload.statusBarUsageWindowOverrides !== undefined)
  ).toBe(false)
})

it('keeps pins browser-local when the paired host predates pin map persistence', async () => {
  const runtime = createPinHostHarness({ 'legacy-host': undefined })
  webRuntimeState.activeEnvironment = testEnvironment('legacy-host')
  const ui = createWebUiApi()
  await ui.get()
  await ui.set({ statusBarUsageWindowOverrides: { claude: 'weekly' } })

  const reloadedUi = createWebUiApi()
  expect((await reloadedUi.get()).statusBarUsageWindowOverrides).toEqual({ claude: 'weekly' })
  expect(runtime.uiSetPayloads).toHaveLength(0)
})

it('merges concurrent clients pin deltas atomically on hosts supporting pin patches', async () => {
  const runtime = createPinHostHarness({ 'host-a': { gemini: 'session' } })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const clientA = createWebUiApi()
  const clientB = createWebUiApi()
  await Promise.all([clientA.get(), clientB.get()])

  // Hold client A's ui.set after its pre-write read; client B writes Codex while A is in flight.
  const releaseSetA = runtime.deferSet('host-a')
  const writeA = clientA.set({
    statusBarUsageWindowOverrides: { gemini: 'session', claude: 'weekly' }
  })
  await vi.waitFor(() =>
    expect(runtime.getStartedForHost.filter((id) => id === 'host-a')).toHaveLength(3)
  )
  await clientB.set({ statusBarUsageWindowOverrides: { gemini: 'session', codex: 'monthly' } })
  releaseSetA()
  await writeA

  expect(runtime.pins['host-a']).toEqual({
    gemini: 'session',
    claude: 'weekly',
    codex: 'monthly'
  })
  const pinWrites = runtime.uiSetPayloads.filter(
    (entry) => entry.payload.statusBarUsageWindowOverridesPatch !== undefined
  )
  expect(pinWrites.map((entry) => entry.payload.statusBarUsageWindowOverridesPatch)).toEqual(
    expect.arrayContaining([{ claude: 'weekly' }, { codex: 'monthly' }])
  )
  expect(pinWrites).toHaveLength(2)
  expect(
    pinWrites.every((entry) => entry.payload.statusBarUsageWindowOverrides === undefined)
  ).toBe(true)
})

it('falls back to whole-map writes on hosts rejecting the pin patch key without resending it', async () => {
  const runtime = createPinHostHarness({ 'host-a': { claude: 'weekly' } }, { patchCapable: false })
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  await ui.set({ statusBarUsageWindowOverrides: { claude: 'weekly', codex: 'monthly' } })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly', codex: 'monthly' })
  await ui.set({ statusBarUsageWindowOverrides: { codex: 'monthly', kimi: 'session' } })
  expect(runtime.pins['host-a']).toEqual({ codex: 'monthly', kimi: 'session' })

  // First write attempted the patch once (rejected before recording); later writes skip it entirely.
  expect(runtime.uiSetPayloads.map((entry) => entry.payload)).toEqual([
    { statusBarUsageWindowOverrides: { claude: 'weekly', codex: 'monthly' } },
    { statusBarUsageWindowOverrides: { codex: 'monthly', kimi: 'session' } }
  ])
})

it('never sends the legacy whole-map fallback to a new host switched mid-patch-rejection', async () => {
  let releasePatchReject!: () => void
  const patchRejectGate = new Promise<void>((resolve) => {
    releasePatchReject = resolve
  })
  const runtime = createPinHostHarness(
    {
      'host-a': { claude: 'weekly' },
      'host-b': { gemini: 'session' }
    },
    { patchCapable: false, beforePatchReject: () => patchRejectGate }
  )
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  const ui = createWebUiApi()
  await ui.get()

  const writePromise = ui.set({
    statusBarUsageWindowOverrides: { claude: 'weekly', codex: 'monthly' }
  })
  // Wait until host A's patch write reaches the legacy host and blocks before rejecting.
  await vi.waitFor(() =>
    expect(
      callRuntimeResult.mock.calls.some(
        ([method, payload]) =>
          method === 'ui.set' &&
          isRecord(payload) &&
          payload.statusBarUsageWindowOverridesPatch !== undefined
      )
    ).toBe(true)
  )

  // Browser switches to host B before host A's invalid_argument rejection settles.
  webRuntimeState.activeEnvironment = testEnvironment('host-b')
  releasePatchReject()
  await writePromise

  // Host B must never receive host A's merged whole map (or any ui.set from host A's write).
  expect(runtime.uiSetPayloads).toEqual([])
  expect(
    callRuntimeResult.mock.calls.filter(
      ([method, payload]) =>
        method === 'ui.set' &&
        isRecord(payload) &&
        payload.statusBarUsageWindowOverrides !== undefined
    )
  ).toEqual([])
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly' })
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })

  // Returning to host A without hydration replays the retained delta via whole-map on host A only.
  webRuntimeState.activeEnvironment = testEnvironment('host-a')
  await ui.set({ statusBarUsageWindowOverrides: { claude: 'weekly', codex: 'monthly' } })
  expect(runtime.pins['host-a']).toEqual({ claude: 'weekly', codex: 'monthly' })
  expect(runtime.pins['host-b']).toEqual({ gemini: 'session' })
})
