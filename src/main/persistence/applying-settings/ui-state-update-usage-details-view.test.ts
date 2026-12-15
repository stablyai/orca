import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI } from './ui-state-update'

it('heals invalid stored usage details view on the next real UI update', () => {
  const state = getDefaultPersistedState('/profile')
  Object.assign(state.ui, { usageDetailsView: 'future-mode' })
  const ops = {
    state,
    removeRetainedBlob: () => {},
    setActiveView: () => false,
    getUI: () => getPersistedUI(state, state.ui.activeView),
    scheduleSave: () => {},
    notifyUIChanged: () => {}
  }

  updatePersistedUI(ops, { rightSidebarOpen: !state.ui.rightSidebarOpen })
  expect(state.ui.usageDetailsView).toBe('ring')
})
