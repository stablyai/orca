// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'
import type { BotSidebarFolderState } from '../../../../../shared/bots/bot-sidebar-folders'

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

it('persists bot folders offline and preserves them when hydrating from a paired host', async () => {
  const folders: BotSidebarFolderState = {
    folders: [{ id: 'folder-1', name: 'Research', parentId: null }],
    placements: { 'bot-1': 'folder-1' }
  }
  callRuntimeResult.mockRejectedValue(new Error('Host offline'))
  await createWebUiApi().saveBotSidebarFolders(folders)
  await expect(createWebUiApi().get()).resolves.toMatchObject({ botSidebarFolders: folders })

  callRuntimeResult.mockResolvedValue({
    ui: {
      botSidebarFolders: { folders: [], placements: {} },
      editorFontZoomLevel: 2
    }
  })
  await expect(createWebUiApi().get()).resolves.toMatchObject({
    botSidebarFolders: folders,
    editorFontZoomLevel: 2
  })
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
