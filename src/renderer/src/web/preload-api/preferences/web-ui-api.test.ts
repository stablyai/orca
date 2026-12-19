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

it('keeps bot squads and squad folds isolated on a paired client', async () => {
  const localSquads = [
    { id: 'sq-1', name: 'VideoStudio Squad', memberKeys: ['local/a'], createdAt: 100 }
  ]
  callRuntimeResult.mockResolvedValue({
    ui: {
      botSquads: [{ id: 'sq-host', name: 'Host Squad', memberKeys: [], createdAt: 1 }],
      botSquadFolds: { 'sq-1': 'open' }
    }
  })
  const ui = createWebUiApi()

  await ui.set({
    botSquads: localSquads,
    botSquadFolds: { 'sq-1': 'folded' },
    editorFontZoomLevel: 1
  })
  expect(callRuntimeResult).toHaveBeenCalledWith('ui.set', { editorFontZoomLevel: 1 }, 15_000)

  const merged = await ui.get()
  expect(merged.botSquads).toEqual(localSquads)
  expect(merged.botSquadFolds).toEqual({ 'sq-1': 'folded' })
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
