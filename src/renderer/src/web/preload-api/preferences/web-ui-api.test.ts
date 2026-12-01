// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'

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
