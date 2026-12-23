// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
import { withFallback } from '../web-fallback-api'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { UI_STORAGE_KEY } from '../web-storage'
import {
  acknowledgePendingShowBothQuotas,
  readPendingShowBothQuotasEntry,
  queuePendingShowBothQuotas,
  replayPendingShowBothQuotas
} from './web-pending-show-both-quotas'
import { createWebUiApi } from './web-ui-api'

function deferred(): {
  promise: Promise<void>
  resolve: () => void
  reject: (reason?: unknown) => void
} {
  let resolve!: () => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = () => res()
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50 && !predicate(); attempt += 1) {
    await Promise.resolve()
  }
  expect(predicate()).toBe(true)
}

function readPendingEntry(environmentId?: string) {
  return readPendingShowBothQuotasEntry(environmentId) ?? null
}

function makeEnv(id: string, createdAt: number): StoredWebRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt,
    updatedAt: createdAt,
    pairingRevision: createdAt,
    lastUsedAt: createdAt,
    runtimeId: `rt-${id}`,
    preferredEndpointId: `ep-${id}`,
    endpoints: [
      {
        id: `ep-${id}`,
        kind: 'websocket',
        label: 'Local',
        endpoint: `ws://127.0.0.1:${6800 + createdAt}`,
        deviceToken: `tok-${id}`,
        publicKeyB64: 'AAAA'
      }
    ]
  }
}

afterEach(() => {
  callRuntimeResult.mockReset()
  webRuntimeState.activeEnvironment = null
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

it('replays a Show-both-quotas opt-in an older host rejected instead of letting false clobber it', async () => {
  let hostAcceptsShowBothQuotas = false
  callRuntimeResult.mockImplementation(async (method: string) => {
    if (method === 'ui.get') {
      return { ui: { statusBarShowBothQuotas: false } }
    }
    if (method === 'ui.set' && !hostAcceptsShowBothQuotas) {
      throw new Error('unknown field')
    }
    return undefined
  })
  const ui = createWebUiApi()

  await ui.set({ statusBarShowBothQuotas: true })
  expect(readPendingEntry()).not.toBeNull()

  hostAcceptsShowBothQuotas = true
  callRuntimeResult.mockClear()
  const got = await ui.get()
  expect(got.statusBarShowBothQuotas).toBe(true)
  expect(callRuntimeResult).toHaveBeenCalledWith(
    'ui.set',
    { statusBarShowBothQuotas: true },
    15_000
  )
  expect(readPendingEntry()).toBeNull()
})

it('clears the pending Show-both-quotas write once the host acknowledges it', async () => {
  callRuntimeResult.mockImplementation(async (method: string) =>
    method === 'ui.get' ? { ui: { statusBarShowBothQuotas: false } } : undefined
  )
  const ui = createWebUiApi()

  await ui.set({ statusBarShowBothQuotas: true })
  expect(readPendingEntry()).toBeNull()

  const got = await ui.get()
  expect(got.statusBarShowBothQuotas).toBe(false)
})

it('acknowledges a Show-both-quotas write by identity, not value, under concurrent same-value writes', async () => {
  const setCalls: ReturnType<typeof deferred>[] = []
  let hostAcceptsShowBothQuotas = false
  callRuntimeResult.mockImplementation((method: string) => {
    if (method === 'ui.get') {
      return Promise.resolve({ ui: { statusBarShowBothQuotas: false } })
    }
    if (method === 'ui.set' && !hostAcceptsShowBothQuotas) {
      const call = deferred()
      setCalls.push(call)
      return call.promise
    }
    return Promise.resolve(undefined)
  })
  const ui = createWebUiApi()

  const writeA = ui.set({ statusBarShowBothQuotas: true })
  const writeB = ui.set({ statusBarShowBothQuotas: false })
  const writeC = ui.set({ statusBarShowBothQuotas: true })
  const pendingC = readPendingEntry()
  expect(pendingC?.statusBarShowBothQuotas).toBe(true)
  expect(typeof pendingC?.writeId).toBe('string')
  expect(pendingC?.writeId).not.toBe('')

  setCalls[0]!.resolve()
  await writeA
  expect(readPendingEntry()).toEqual(pendingC)

  setCalls[1]!.resolve()
  await writeB
  expect(readPendingEntry()).toEqual(pendingC)

  setCalls[2]!.reject(new Error('timed out'))
  await writeC
  expect(readPendingEntry()).toEqual(pendingC)

  hostAcceptsShowBothQuotas = true
  const got = await ui.get()
  expect(got.statusBarShowBothQuotas).toBe(true)
  expect(readPendingEntry()).toBeNull()
})

it('does not let a settling Show-both-quotas replay overwrite a newer toggle', async () => {
  const replayCall = deferred()
  let replayStarted = false
  let setCallCount = 0
  callRuntimeResult.mockImplementation((method: string) => {
    if (method === 'ui.get') {
      return Promise.resolve({ ui: { statusBarShowBothQuotas: true } })
    }
    if (method === 'ui.set') {
      setCallCount += 1
      if (setCallCount === 1) {
        return Promise.reject(new Error('unknown field'))
      }
      if (setCallCount === 2) {
        replayStarted = true
        return replayCall.promise
      }
      return Promise.resolve(undefined)
    }
    return Promise.resolve(undefined)
  })
  const ui = createWebUiApi()

  await ui.set({ statusBarShowBothQuotas: true })
  const getPromise = ui.get()
  await flushUntil(() => replayStarted)

  await ui.set({ statusBarShowBothQuotas: false })
  replayCall.reject(new Error('timed out'))
  const got = await getPromise

  expect(got.statusBarShowBothQuotas).toBe(false)
  const stored = JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}')
  expect(stored.statusBarShowBothQuotas).toBe(false)
  expect(readPendingEntry()).toBeNull()
})

it('replay leaves the host value untouched after a newer write replaced its entry', async () => {
  const replayCall = deferred()
  let replayStarted = false
  callRuntimeResult.mockImplementation(() => {
    replayStarted = true
    return replayCall.promise
  })

  queuePendingShowBothQuotas({ statusBarShowBothQuotas: true }, undefined)
  const uiState = { statusBarShowBothQuotas: false }
  const replay = replayPendingShowBothQuotas(uiState, undefined)
  await flushUntil(() => replayStarted)

  const newerWriteId = queuePendingShowBothQuotas({ statusBarShowBothQuotas: false }, undefined)
  expect(acknowledgePendingShowBothQuotas({ statusBarShowBothQuotas: false }, newerWriteId)).toBe(
    true
  )
  replayCall.resolve()
  await replay

  expect(uiState.statusBarShowBothQuotas).toBe(false)
})

it('reflects a successful overlapping replay even after the first replay removed the pending entry', async () => {
  const replayCalls: ReturnType<typeof deferred>[] = []
  let hostAcceptsShowBothQuotas = false
  callRuntimeResult.mockImplementation((method: string) => {
    if (method === 'ui.get') {
      return Promise.resolve({ ui: { statusBarShowBothQuotas: false } })
    }
    if (method === 'ui.set') {
      if (!hostAcceptsShowBothQuotas) {
        return Promise.reject(new Error('unknown field'))
      }
      const call = deferred()
      replayCalls.push(call)
      return call.promise
    }
    return Promise.resolve(undefined)
  })
  const ui = createWebUiApi()

  await ui.set({ statusBarShowBothQuotas: true })
  hostAcceptsShowBothQuotas = true
  const firstGet = ui.get()
  const secondGet = ui.get()
  await flushUntil(() => replayCalls.length === 2)

  replayCalls[0]!.resolve()
  replayCalls[1]!.resolve()
  const [first, second] = await Promise.all([firstGet, secondGet])

  expect(first.statusBarShowBothQuotas).toBe(true)
  expect(second.statusBarShowBothQuotas).toBe(true)
  const stored = JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}')
  expect(stored.statusBarShowBothQuotas).toBe(true)
  expect(readPendingEntry()).toBeNull()
})

it('does not let a second overlapping replay overwrite a newer acknowledged toggle', async () => {
  const replayCalls: ReturnType<typeof deferred>[] = []
  callRuntimeResult.mockImplementation(() => {
    const call = deferred()
    replayCalls.push(call)
    return call.promise
  })

  queuePendingShowBothQuotas({ statusBarShowBothQuotas: true }, undefined)
  const firstUi = { statusBarShowBothQuotas: false }
  const secondUi = { statusBarShowBothQuotas: false }
  const firstReplay = replayPendingShowBothQuotas(firstUi, undefined)
  const secondReplay = replayPendingShowBothQuotas(secondUi, undefined)
  await flushUntil(() => replayCalls.length === 2)

  replayCalls[0]!.resolve()
  await firstReplay
  expect(firstUi.statusBarShowBothQuotas).toBe(true)

  const newerWriteId = queuePendingShowBothQuotas({ statusBarShowBothQuotas: false }, undefined)
  expect(acknowledgePendingShowBothQuotas({ statusBarShowBothQuotas: false }, newerWriteId)).toBe(
    true
  )
  replayCalls[1]!.resolve()
  await secondReplay

  expect(secondUi.statusBarShowBothQuotas).toBe(false)
})

it('merges the host snapshot while retaining a quota toggled during hydration', async () => {
  let resolveHostGet: (value: unknown) => void = () => {}
  const hostGet = new Promise<unknown>((resolve) => {
    resolveHostGet = resolve
  })
  callRuntimeResult.mockImplementation((method: string) => {
    if (method === 'ui.get') {
      return hostGet
    }
    return Promise.resolve(undefined)
  })
  const ui = createWebUiApi()
  const getPromise = ui.get()

  await ui.set({ statusBarShowBothQuotas: true })
  resolveHostGet({
    ui: {
      statusBarShowBothQuotas: false,
      browserDefaultUrl: 'https://host.example/',
      workspaceCleanup: {
        dismissals: {
          'worktree-b': {
            worktreeId: 'worktree-b',
            dismissedAt: 1,
            fingerprint: 'fp-b',
            classifierVersion: 2
          }
        }
      }
    }
  })
  const got = await getPromise

  expect(got.statusBarShowBothQuotas).toBe(true)
  expect(got.browserDefaultUrl).toBe('https://host.example/')
  expect(got.workspaceCleanup?.dismissals['worktree-b']).toMatchObject({
    worktreeId: 'worktree-b'
  })
  const stored = JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}')
  expect(stored.statusBarShowBothQuotas).toBe(true)
  expect(stored.workspaceCleanup.dismissals['worktree-b']).toMatchObject({
    worktreeId: 'worktree-b'
  })
})

it('uses shared storage freshness when another tab toggles and acknowledges during hydration', async () => {
  vi.resetModules()
  const { createWebUiApi: createTabA } = await import('./web-ui-api')
  let resolveHostGet: (value: unknown) => void = () => {}
  const hostGet = new Promise<unknown>((resolve) => {
    resolveHostGet = resolve
  })
  callRuntimeResult.mockImplementation((method: string) =>
    method === 'ui.get' ? hostGet : Promise.resolve(undefined)
  )
  const tabA = createTabA()
  const getPromise = tabA.get()

  const storedUi = JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}')
  window.localStorage.setItem(
    UI_STORAGE_KEY,
    JSON.stringify({ ...storedUi, statusBarShowBothQuotas: true })
  )
  vi.resetModules()
  const otherTab = await import('./web-pending-show-both-quotas')
  const otherWriteId = otherTab.queuePendingShowBothQuotas(
    { statusBarShowBothQuotas: true },
    undefined
  )
  expect(
    otherTab.acknowledgePendingShowBothQuotas({ statusBarShowBothQuotas: true }, otherWriteId)
  ).toBe(true)
  expect(readPendingEntry()).toBeNull()

  resolveHostGet({
    ui: { statusBarShowBothQuotas: false, browserDefaultUrl: 'https://host.example/' }
  })
  const got = await getPromise

  expect(got.statusBarShowBothQuotas).toBe(true)
  expect(got.browserDefaultUrl).toBe('https://host.example/')
  const stored = JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}')
  expect(stored.statusBarShowBothQuotas).toBe(true)
})

it('does not replay or clear a pending quota write on a replacement environment', async () => {
  webRuntimeState.activeEnvironment = makeEnv('host-a', 1)
  queuePendingShowBothQuotas({ statusBarShowBothQuotas: true }, 'host-a')
  const pending = readPendingEntry('host-a')
  webRuntimeState.activeEnvironment = makeEnv('host-b', 2)
  const ui = { statusBarShowBothQuotas: false }

  await replayPendingShowBothQuotas(ui, 'host-b')

  expect(callRuntimeResult).not.toHaveBeenCalled()
  expect(ui.statusBarShowBothQuotas).toBe(false)
  queuePendingShowBothQuotas({ statusBarShowBothQuotas: false }, 'host-b')
  expect(readPendingEntry('host-a')).toEqual(pending)
})

it('discards a stale host response when pairing changes during Show-both-quotas replay', async () => {
  webRuntimeState.activeEnvironment = makeEnv('host-a', 1)
  const replayCall = deferred()
  let replayStarted = false
  let setCallCount = 0
  callRuntimeResult.mockImplementation((method: string) => {
    if (method === 'ui.get') {
      return Promise.resolve({
        ui: { statusBarShowBothQuotas: false, browserDefaultUrl: 'https://host-a.example/' }
      })
    }
    if (method === 'ui.set') {
      setCallCount += 1
      if (setCallCount === 1) {
        return Promise.reject(new Error('unknown field'))
      }
      replayStarted = true
      return replayCall.promise
    }
    return Promise.resolve(undefined)
  })
  const ui = createWebUiApi()

  await ui.set({ statusBarShowBothQuotas: true })
  const getPromise = ui.get()
  await flushUntil(() => replayStarted)

  webRuntimeState.activeEnvironment = makeEnv('host-b', 2)
  replayCall.reject(new Error('timed out'))
  const got = await getPromise

  expect(got.statusBarShowBothQuotas).toBe(true)
  expect(got.browserDefaultUrl).not.toBe('https://host-a.example/')
  const stored = JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}')
  expect(stored.statusBarShowBothQuotas).toBe(true)
  expect(stored.browserDefaultUrl).not.toBe('https://host-a.example/')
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

it('reflects an acknowledged value when an overlapping replay fails', async () => {
  const calls: ReturnType<typeof deferred>[] = []
  callRuntimeResult.mockImplementation(() => {
    const call = deferred()
    calls.push(call)
    return call.promise
  })
  queuePendingShowBothQuotas({ statusBarShowBothQuotas: true }, undefined)
  const first = { statusBarShowBothQuotas: false }
  const second = { statusBarShowBothQuotas: false }
  const firstReplay = replayPendingShowBothQuotas(first, undefined)
  const secondReplay = replayPendingShowBothQuotas(second, undefined)
  calls[0]!.resolve()
  await firstReplay
  calls[1]!.reject(new Error('offline'))
  await secondReplay
  expect(second.statusBarShowBothQuotas).toBe(true)
})

it('preserves a newer quota choice while persisting a feature interaction response', async () => {
  let resolveInteraction!: (value: unknown) => void
  const interaction = new Promise<unknown>((resolve) => {
    resolveInteraction = resolve
  })
  callRuntimeResult.mockImplementation((method: string) =>
    method === 'ui.recordFeatureInteraction' ? interaction : Promise.resolve(undefined)
  )
  const ui = createWebUiApi()
  const request = ui.recordFeatureInteraction('browser')
  await ui.set({ statusBarShowBothQuotas: true })
  resolveInteraction({
    ui: { statusBarShowBothQuotas: false, browserDefaultUrl: 'https://host.example/' }
  })
  const result = await request
  expect(result.statusBarShowBothQuotas).toBe(true)
  expect(result.browserDefaultUrl).toBe('https://host.example/')
  expect(
    JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}').statusBarShowBothQuotas
  ).toBe(true)
})

it.each([false, true])(
  'failed replay leaves newer quota choice alone (acknowledged: %s)',
  async (acknowledge) => {
    const call = deferred()
    callRuntimeResult.mockReturnValue(call.promise)
    queuePendingShowBothQuotas({ statusBarShowBothQuotas: true }, undefined)
    const state = { statusBarShowBothQuotas: false }
    const replay = replayPendingShowBothQuotas(state, undefined)
    const newer = queuePendingShowBothQuotas({ statusBarShowBothQuotas: false }, undefined)
    if (acknowledge) {
      acknowledgePendingShowBothQuotas({ statusBarShowBothQuotas: false }, newer)
    }
    call.reject(new Error('offline'))
    await replay
    expect(state.statusBarShowBothQuotas).toBe(false)
  }
)

it('leaves desktop-only native window-shown hooks undefined through withFallback', () => {
  const ui = withFallback({ ui: createWebUiApi() }, []).ui

  expect(ui.isWindowShown).toBeUndefined()
  expect(ui.onWindowShownChanged).toBeUndefined()
})

it('keeps a newer tab write queued when it lands during acknowledgment', () => {
  const update = { statusBarShowBothQuotas: true }
  const id = queuePendingShowBothQuotas(update, 'host')
  const storage = window.localStorage
  let interrupted = false
  vi.stubGlobal('localStorage', {
    getItem: storage.getItem.bind(storage),
    setItem: storage.setItem.bind(storage),
    removeItem(key: string) {
      if (!interrupted) {
        interrupted = true
        queuePendingShowBothQuotas({ statusBarShowBothQuotas: false }, 'host')
      }
      storage.removeItem(key)
    }
  })
  try {
    acknowledgePendingShowBothQuotas(update, id, 'host')
    expect(readPendingEntry('host')?.statusBarShowBothQuotas).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('preserves a home page cleared during quota replay', async () => {
  const replay = deferred()
  const url = 'https://old.example/'
  window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ browserDefaultUrl: url }))
  queuePendingShowBothQuotas({ statusBarShowBothQuotas: true }, undefined)
  let started = false
  callRuntimeResult.mockImplementation((method: string) => {
    if (method === 'ui.get') {
      return Promise.resolve({ ui: { browserDefaultUrl: url, statusBarShowBothQuotas: false } })
    }
    started = true
    return replay.promise
  })
  const hydration = createWebUiApi().get()
  await flushUntil(() => started)
  window.localStorage.setItem(UI_STORAGE_KEY, '{}')
  replay.resolve()
  expect((await hydration).browserDefaultUrl).not.toBe(url)
})

it('retains a pending quota acknowledged during a read only for that read', async () => {
  const write = deferred()
  const snapshot = deferred()
  callRuntimeResult.mockImplementation((method: string) =>
    method === 'ui.set'
      ? write.promise
      : snapshot.promise.then(() => ({ ui: { statusBarShowBothQuotas: false } }))
  )
  const ui = createWebUiApi()
  const saving = ui.set({ statusBarShowBothQuotas: true })
  const stale = ui.get()
  write.resolve()
  await saving
  snapshot.resolve()
  expect((await stale).statusBarShowBothQuotas).toBe(true)
  expect((await ui.get()).statusBarShowBothQuotas).toBe(false)
})

it('ignores another paired host’s quota edit during hydration', async () => {
  webRuntimeState.activeEnvironment = makeEnv('host-a', 1)
  const snapshot = deferred()
  callRuntimeResult.mockImplementation(() =>
    snapshot.promise.then(() => ({ ui: { statusBarShowBothQuotas: false } }))
  )
  const hydration = createWebUiApi().get()
  queuePendingShowBothQuotas({ statusBarShowBothQuotas: true }, 'host-b')
  window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify({ statusBarShowBothQuotas: true }))
  snapshot.resolve()
  expect((await hydration).statusBarShowBothQuotas).toBe(false)
})
