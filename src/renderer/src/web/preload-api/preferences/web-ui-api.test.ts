// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'
import { UiUpdateFields } from '../../../../../shared/rpc-contract/client-ui/client-ui-params'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'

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

it('preserves host preference writes when a browser uses an unsupported workspace filter', async () => {
  webRuntimeState.activeEnvironment = {
    id: 'paired-host',
    name: 'Paired host',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: 'ws'
  }
  const oldSchema = UiUpdateFields.omit({ hideSecondaryWorkspaces: true })
  let supportsFilter = false
  let hostUI = { sortBy: 'recent', hideSecondaryWorkspaces: false }
  callRuntimeResult.mockImplementation(async (method: string, params: unknown) => {
    if (method === 'ui.set') {
      const updates = (supportsFilter ? UiUpdateFields : oldSchema).parse(params)
      hostUI = { ...hostUI, ...updates }
    }
    return { ui: hostUI, acceptsHideSecondaryWorkspaces: supportsFilter }
  })
  const ui = createWebUiApi()
  const setWithAck = ui.setWithAck
  if (!setWithAck) {
    throw new Error('Expected an acknowledged web UI writer')
  }

  await ui.get()
  await setWithAck({ sortBy: 'name', hideSecondaryWorkspaces: true })
  expect(hostUI).toEqual({ sortBy: 'name', hideSecondaryWorkspaces: false })
  expect((await ui.get()).hideSecondaryWorkspaces).toBe(true)

  supportsFilter = true
  await ui.get()
  await setWithAck({ hideSecondaryWorkspaces: true })
  expect(hostUI.hideSecondaryWorkspaces).toBe(true)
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
