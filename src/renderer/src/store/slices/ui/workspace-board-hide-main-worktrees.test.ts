import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

describe('workspaceBoardHideMainWorktrees hydration', () => {
  const setMock = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    setMock.mockClear()
    vi.stubGlobal('window', { api: { ui: { set: setMock } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('defaults older saved UI state missing workspaceBoardHideMainWorktrees to false and hydrates persisted values', () => {
    const store = createUIStore()
    const legacyUI = makePersistedUI()
    delete legacyUI.workspaceBoardHideMainWorktrees

    store.getState().hydratePersistedUI(legacyUI, 'startup')
    expect(store.getState().workspaceBoardHideMainWorktrees).toBe(false)

    store
      .getState()
      .hydratePersistedUI(makePersistedUI({ workspaceBoardHideMainWorktrees: true }), 'sync')
    expect(store.getState().workspaceBoardHideMainWorktrees).toBe(true)

    store.getState().setWorkspaceBoardHideMainWorktrees(false)
    expect(store.getState().workspaceBoardHideMainWorktrees).toBe(false)
    expect(setMock).toHaveBeenCalledWith({ workspaceBoardHideMainWorktrees: false })
  })
})
