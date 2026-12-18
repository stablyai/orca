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
import { BOT_SIDEBAR_FOLDERS_STORAGE_KEY } from './web-ui-folder-record'
import { UI_STORAGE_KEY } from '../web-storage'

afterEach(() => {
  callRuntimeResult.mockReset()
  window.localStorage.clear()
})

it('settles a folder-only write before the paired host answers', async () => {
  callRuntimeResult.mockImplementation(() => new Promise<void>(() => {}))
  const ui = createWebUiApi()
  await ui.set({
    botSidebarFolders: {
      folders: [{ id: 'work', name: 'Work', collapsed: false }],
      membership: {}
    },
    botSidebarFoldersBase: { folders: [], membership: {} }
  })
  expect(callRuntimeResult).not.toHaveBeenCalled()
  expect(window.localStorage.getItem(UI_STORAGE_KEY)).toBeNull()
  expect(JSON.parse(window.localStorage.getItem(BOT_SIDEBAR_FOLDERS_STORAGE_KEY) ?? '{}')).toEqual({
    folders: [{ id: 'work', name: 'Work', collapsed: false }],
    membership: {}
  })
})

it('does not let a host refresh write back an older folder layout', async () => {
  window.localStorage.setItem(
    UI_STORAGE_KEY,
    JSON.stringify({ sidebarWidth: 200, botSidebarFolders: { folders: [], membership: {} } })
  )
  window.localStorage.setItem(
    BOT_SIDEBAR_FOLDERS_STORAGE_KEY,
    JSON.stringify({
      folders: [{ id: 'home', name: 'Home', collapsed: false }],
      membership: {}
    })
  )
  callRuntimeResult.mockResolvedValue({ ui: { sidebarWidth: 280 } })
  const ui = createWebUiApi()
  await ui.get()
  expect(JSON.parse(window.localStorage.getItem(BOT_SIDEBAR_FOLDERS_STORAGE_KEY) ?? '{}')).toEqual({
    folders: [{ id: 'home', name: 'Home', collapsed: false }],
    membership: {}
  })
  const blob = JSON.parse(window.localStorage.getItem(UI_STORAGE_KEY) ?? '{}')
  expect(blob.botSidebarFolders.folders).toEqual([{ id: 'home', name: 'Home', collapsed: false }])
  expect(blob.sidebarWidth).toBe(280)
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

it('leaves desktop-only native window-shown hooks undefined through withFallback', () => {
  const ui = withFallback({ ui: createWebUiApi() }, []).ui

  expect(ui.isWindowShown).toBeUndefined()
  expect(ui.onWindowShownChanged).toBeUndefined()
})
