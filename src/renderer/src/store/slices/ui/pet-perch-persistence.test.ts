import { afterEach, expect, it, vi } from 'vitest'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubUiSet(): ReturnType<typeof vi.fn> {
  const set = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', { api: { ui: { set } } })
  return set
}

it('defaults perching off, persists the toggle, and restores it on hydration', () => {
  const set = stubUiSet()
  const store = createUIStore()
  store.getState().hydratePersistedUI(makePersistedUI())
  expect(store.getState().petPerchOnComposer).toBe(false)

  store.getState().setPetPerchOnComposer(true)
  expect(set).toHaveBeenLastCalledWith({ petPerchOnComposer: true })

  const reloaded = createUIStore()
  reloaded.getState().hydratePersistedUI(makePersistedUI({ petPerchOnComposer: true }))
  expect(reloaded.getState().petPerchOnComposer).toBe(true)
})

it('keeps one composer edge per pane and drops it on unregister', () => {
  stubUiSet()
  const store = createUIStore()
  const edge = { left: 10, top: 400, width: 300 }
  store.getState().setPetPerchComposerRect('tab-1:leaf-1', edge)
  const registered = store.getState().petPerchComposerRects
  store.getState().setPetPerchComposerRect('tab-1:leaf-1', { ...edge })
  expect(store.getState().petPerchComposerRects).toBe(registered)

  store.getState().setPetPerchComposerRect('tab-1:leaf-1', { ...edge, top: 380 })
  expect(store.getState().petPerchComposerRects).toEqual({
    'tab-1:leaf-1': { ...edge, top: 380 }
  })

  store.getState().setPetPerchComposerRect('tab-1:leaf-1', null)
  expect(store.getState().petPerchComposerRects).toEqual({})
})
