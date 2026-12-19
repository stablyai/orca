// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'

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
  queuePendingShowBothQuotas,
  replayPendingShowBothQuotas
} from './web-pending-show-both-quotas'
import { createWebUiApi } from './web-ui-api'

const PENDING_SHOW_BOTH_QUOTAS_KEY = 'orca.web.pendingStatusBarShowBothQuotas.v1'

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

function readPendingEntry(): { statusBarShowBothQuotas?: boolean; writeId?: string } | null {
  const raw = window.localStorage.getItem(PENDING_SHOW_BOTH_QUOTAS_KEY)
  return raw ? JSON.parse(raw) : null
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
  expect(window.localStorage.getItem('orca.web.pendingStatusBarShowBothQuotas.v1')).not.toBeNull()

  hostAcceptsShowBothQuotas = true
  callRuntimeResult.mockClear()
  const got = await ui.get()
  expect(got.statusBarShowBothQuotas).toBe(true)
  expect(callRuntimeResult).toHaveBeenCalledWith(
    'ui.set',
    { statusBarShowBothQuotas: true },
    15_000
  )
  expect(window.localStorage.getItem('orca.web.pendingStatusBarShowBothQuotas.v1')).toBeNull()
})

it('clears the pending Show-both-quotas write once the host acknowledges it', async () => {
  callRuntimeResult.mockImplementation(async (method: string) =>
    method === 'ui.get' ? { ui: { statusBarShowBothQuotas: false } } : undefined
  )
  const ui = createWebUiApi()

  await ui.set({ statusBarShowBothQuotas: true })
  expect(window.localStorage.getItem('orca.web.pendingStatusBarShowBothQuotas.v1')).toBeNull()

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
  expect(window.localStorage.getItem(PENDING_SHOW_BOTH_QUOTAS_KEY)).toBeNull()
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
  expect(window.localStorage.getItem(PENDING_SHOW_BOTH_QUOTAS_KEY)).toBeNull()
})

it('replay leaves the host value untouched after a newer write replaced its entry', async () => {
  const replayCall = deferred()
  let replayStarted = false
  callRuntimeResult.mockImplementation(() => {
    replayStarted = true
    return replayCall.promise
  })

  queuePendingShowBothQuotas({ statusBarShowBothQuotas: true })
  const uiState = { statusBarShowBothQuotas: false }
  const replay = replayPendingShowBothQuotas(uiState)
  await flushUntil(() => replayStarted)

  const newerWriteId = queuePendingShowBothQuotas({ statusBarShowBothQuotas: false })
  expect(acknowledgePendingShowBothQuotas({ statusBarShowBothQuotas: false }, newerWriteId)).toBe(
    true
  )
  replayCall.resolve()
  await replay

  expect(uiState.statusBarShowBothQuotas).toBe(false)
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
