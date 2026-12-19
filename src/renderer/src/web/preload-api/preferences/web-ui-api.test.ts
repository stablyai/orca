// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
import { withFallback } from '../web-fallback-api'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'

afterEach(() => {
  callRuntimeResult.mockReset()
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
