// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
import type * as WebRuntimeSession from '../../runtime/client/web-runtime-session'

const { callRuntimeResult, requireActiveEnvironmentOrNull } = vi.hoisted(() => ({
  callRuntimeResult: vi.fn(),
  requireActiveEnvironmentOrNull: vi.fn<() => { id: string } | null>(() => null)
}))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))
vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeSession>()),
  requireActiveEnvironmentOrNull
}))

import { createWebUiApi } from './web-ui-api'

afterEach(() => {
  callRuntimeResult.mockReset()
  requireActiveEnvironmentOrNull.mockReset()
  requireActiveEnvironmentOrNull.mockReturnValue(null)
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

it('preserves automatic account switching notice dismissal when a downgraded host rejects ui.set', async () => {
  requireActiveEnvironmentOrNull.mockReturnValue({ id: 'env-downgraded' })
  const ui = createWebUiApi()
  callRuntimeResult.mockResolvedValueOnce({ ui: { automaticAccountSwitchNoticeDismissed: false } })
  expect((await ui.get()).automaticAccountSwitchNoticeDismissed).toBe(false)

  callRuntimeResult.mockRejectedValueOnce(new Error('invalid_argument'))
  await ui.set({ automaticAccountSwitchNoticeDismissed: true })

  callRuntimeResult.mockResolvedValueOnce({ ui: { automaticAccountSwitchNoticeDismissed: false } })
  expect((await ui.get()).automaticAccountSwitchNoticeDismissed).toBe(true)
})

it('preserves a dismissal while a stale host read completes after a successful write', async () => {
  requireActiveEnvironmentOrNull.mockReturnValue({ id: 'env-current' })
  const ui = createWebUiApi()
  callRuntimeResult.mockResolvedValueOnce(undefined)
  await ui.set({ automaticAccountSwitchNoticeDismissed: true })

  callRuntimeResult.mockResolvedValueOnce({ ui: { automaticAccountSwitchNoticeDismissed: false } })
  expect((await ui.get()).automaticAccountSwitchNoticeDismissed).toBe(true)
})

it('does not apply a feature-interaction response from a host that is no longer active', async () => {
  requireActiveEnvironmentOrNull.mockReturnValue({ id: 'env-a' })
  let resolveRequest: ((value: { ui: { featureInteractions: {} } }) => void) | undefined
  callRuntimeResult.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveRequest = resolve
      })
  )
  const ui = createWebUiApi()
  const request = ui.recordFeatureInteraction('usage-tracking')
  requireActiveEnvironmentOrNull.mockReturnValue({ id: 'env-b' })
  resolveRequest?.({ ui: { featureInteractions: {} } })

  await request
  expect(window.localStorage.getItem('orca.web.ui.v1')).toContain('usage-tracking')
})
