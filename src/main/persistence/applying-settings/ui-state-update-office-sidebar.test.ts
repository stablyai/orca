import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { updatePersistedUI } from './ui-state-update'
import { getPersistedUI } from './ui-state-read'

function persisted() {
  const state = getDefaultPersistedState('/profile')
  const read = () => getPersistedUI(state, state.ui.activeView)
  const update = (updates: Partial<typeof state.ui>) =>
    updatePersistedUI(
      {
        state,
        removeRetainedBlob: () => {},
        setActiveView: () => false,
        getUI: read,
        scheduleSave: () => {},
        notifyUIChanged: () => {}
      },
      updates
    )
  return { state, read, update }
}

it('stores unset Office sidebar values as the read path returns them, so unchanged writes compare equal', () => {
  const ui = persisted()
  ui.update({ sidebarProjectsFirst: true })

  expect(ui.state.ui.sidebarOfficeHeight).toBeUndefined()
  expect(ui.state.ui.sidebarOfficeIndex).toBeUndefined()
  expect(ui.read().sidebarOfficeHeight).toBe(ui.state.ui.sidebarOfficeHeight)
  expect(ui.read().sidebarOfficeIndex).toBe(ui.state.ui.sidebarOfficeIndex)
})

it('stores a reset Office sidebar height as unset', () => {
  const ui = persisted()
  ui.update({ sidebarOfficeHeight: 240 })
  expect(ui.state.ui.sidebarOfficeHeight).toBe(240)

  ui.update({ sidebarOfficeHeight: null })
  expect(ui.state.ui.sidebarOfficeHeight).toBeUndefined()
})
