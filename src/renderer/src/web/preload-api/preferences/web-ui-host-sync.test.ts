// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeSession from '../../runtime/client/web-runtime-session'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import { createWebUiApi } from './web-ui-api'
import type { UIUpdates } from './web-new-host-ui-keys'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-session', async (original) => ({
  ...(await original<typeof WebRuntimeSession>()),
  getClientForEnvironment: () => ({ call })
}))

const host = {
  id: 'paired',
  name: 'Test host',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: 'old',
  preferredEndpointId: 'test',
  endpoints: []
}

function reply(runtimeId: string, ui: UIUpdates) {
  return { id: 'test', ok: true, result: { ui }, _meta: { runtimeId } }
}

function legacyRejection() {
  return {
    id: 'test',
    ok: false,
    error: { code: 'invalid_argument', message: 'Unknown status bar migration flag' },
    _meta: { runtimeId: 'old' }
  }
}

beforeEach(() => {
  webRuntimeState.activeEnvironment = host
})

afterEach(() => {
  call.mockReset()
  webRuntimeState.activeEnvironment = null
  window.localStorage.clear()
})

it.each(['old', null])(
  'keeps replacement settings after a reply from %s was delayed',
  async (runtimeId) => {
    webRuntimeState.activeEnvironment = { ...host, runtimeId }
    const delayed = Promise.withResolvers<ReturnType<typeof reply>>()
    call.mockImplementationOnce(() => delayed.promise)
    const ui = createWebUiApi()
    const old = ui.get()

    webRuntimeState.activeEnvironment = { ...host, runtimeId: 'replacement' }
    call.mockResolvedValueOnce(reply('replacement', { statusBarVisible: true }))
    expect((await ui.get()).statusBarVisible).toBe(true)
    delayed.resolve(reply('old', { statusBarVisible: false }))

    expect((await old).statusBarVisible).toBe(true)
    expect(webRuntimeState.activeEnvironment?.runtimeId).toBe('replacement')
  }
)

it('allows the first runtime ID to be learned during a legacy fallback', async () => {
  webRuntimeState.activeEnvironment = { ...host, runtimeId: null }
  const persisted: UIUpdates = { statusBarItems: ['claude'], statusBarVisible: true }
  call.mockImplementation(async (_method, updates: UIUpdates) => {
    if (
      updates._devinStatusBarDefaultAdded !== undefined ||
      updates.statusBarItems?.includes('devin')
    ) {
      return legacyRejection()
    }
    Object.assign(persisted, updates)
    return reply('old', { ...persisted })
  })

  await createWebUiApi().setWithAck?.({
    statusBarItems: ['ssh', 'devin'],
    _devinStatusBarDefaultAdded: true,
    statusBarVisible: false
  })
  expect(persisted).toEqual({ statusBarItems: ['ssh'], statusBarVisible: false })
  expect(webRuntimeState.activeEnvironment?.runtimeId).toBe('old')
})

it('does not save a queued visibility edit to a replacement runtime after a late acknowledgement', async () => {
  const acknowledged = Promise.withResolvers<ReturnType<typeof reply>>()
  const replacement: UIUpdates = { statusBarVisible: true }
  call
    .mockImplementationOnce(() => acknowledged.promise)
    .mockImplementation(async (_method, updates: UIUpdates) => {
      Object.assign(replacement, updates)
      return reply('replacement', replacement)
    })
  const ui = createWebUiApi()
  const first = ui.setWithAck?.({ statusBarItems: ['ssh'] })
  const later = ui.setWithAck?.({ statusBarVisible: false })
  const both = Promise.allSettled([first, later])
  webRuntimeState.activeEnvironment = { ...host, runtimeId: 'replacement' }
  acknowledged.resolve(reply('old', { statusBarItems: ['ssh'] }))

  expect((await both).map(({ status }) => status)).toEqual(['rejected', 'rejected'])
  expect(replacement.statusBarVisible).toBe(true)
  expect(webRuntimeState.activeEnvironment?.runtimeId).toBe('replacement')
})

it('keeps the final visibility change after retrying a rejected legacy write', async () => {
  const refused = Promise.withResolvers<ReturnType<typeof legacyRejection>>()
  const persisted: UIUpdates = { statusBarVisible: true }
  call
    .mockImplementationOnce(() => refused.promise)
    .mockImplementation(async (_method, updates: UIUpdates) => {
      Object.assign(persisted, updates)
      return reply('old', { ...persisted })
    })
  const ui = createWebUiApi()
  const first = ui.setWithAck?.({ _museStatusBarDefaultAdded: true, statusBarVisible: false })
  const last = ui.setWithAck?.({ statusBarVisible: true })
  refused.resolve(legacyRejection())

  await Promise.all([first, last])
  expect(persisted).toEqual({ statusBarVisible: true })
})
