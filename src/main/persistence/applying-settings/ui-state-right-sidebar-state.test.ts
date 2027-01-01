import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI, type UIUpdateOperations } from './ui-state-update'

function createOperations(state: PersistedState) {
  const scheduleSave = vi.fn()
  const notifyUIChanged = vi.fn()
  const operations: UIUpdateOperations = {
    state,
    removeRetainedBlob: vi.fn(),
    setActiveView: vi.fn(() => false),
    getUI: () => getPersistedUI(state, state.ui.activeView),
    scheduleSave,
    notifyUIChanged
  }
  return { operations, scheduleSave, notifyUIChanged }
}

describe('getPersistedUI right sidebar per-workspace fields', () => {
  it('defaults to an empty map and an off switch', () => {
    const state = getDefaultPersistedState('/home/test')
    const ui = getPersistedUI(state, 'terminal')
    expect(ui.rightSidebarStateByWorktree).toEqual({})
    expect(ui.rightSidebarStatePerWorkspace).toBe(false)
  })

  it('keeps only well-formed entries and the boolean switch', () => {
    const state = getDefaultPersistedState('/home/test')
    state.ui = {
      ...state.ui,
      rightSidebarStateByWorktree: JSON.parse(
        '{"wt-a":{"open":true,"tab":"vault","width":300},"wt-b":{"open":"yes"}}'
      ),
      rightSidebarStatePerWorkspace: true
    }
    const ui = getPersistedUI(state, 'terminal')
    expect(ui.rightSidebarStateByWorktree).toEqual({
      'wt-a': { open: true, tab: 'vault', width: 300 }
    })
    expect(ui.rightSidebarStatePerWorkspace).toBe(true)
  })
})

describe('updatePersistedUI right sidebar per-workspace fields', () => {
  it('persists the switch and the map', () => {
    const state = getDefaultPersistedState('/home/test')
    const { operations, scheduleSave } = createOperations(state)
    updatePersistedUI(operations, { rightSidebarStatePerWorkspace: true })
    expect(state.ui.rightSidebarStatePerWorkspace).toBe(true)

    updatePersistedUI(operations, {
      rightSidebarStateByWorktree: {
        'wt-a': { open: false, tab: 'vault', width: 320 },
        'wt-b': { open: 'yes' } as never
      }
    })
    expect(state.ui.rightSidebarStateByWorktree).toEqual({
      'wt-a': { open: false, tab: 'vault', width: 320 }
    })
    expect(scheduleSave).toHaveBeenCalledTimes(2)
  })

  it('keeps the saved map and switch when another field updates', () => {
    const state = getDefaultPersistedState('/home/test')
    state.ui = {
      ...state.ui,
      rightSidebarStatePerWorkspace: true,
      rightSidebarStateByWorktree: { 'wt-a': { open: true, tab: 'explorer', width: 360 } }
    }
    const { operations } = createOperations(state)
    updatePersistedUI(operations, { rightSidebarWidth: 400 })
    expect(state.ui.rightSidebarWidth).toBe(400)
    expect(state.ui.rightSidebarStatePerWorkspace).toBe(true)
    expect(state.ui.rightSidebarStateByWorktree).toEqual({
      'wt-a': { open: true, tab: 'explorer', width: 360 }
    })
  })
})
