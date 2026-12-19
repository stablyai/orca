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
