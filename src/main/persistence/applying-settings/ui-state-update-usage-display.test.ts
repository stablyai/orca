import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI } from './ui-state-update'

it('retains the menu-only usage preference across profile writes and reads', () => {
  const state = getDefaultPersistedState('/profile')
  delete state.ui.statusBarMenuOnlyUsage
  const getUI = () => getPersistedUI(state, 'terminal')
  expect(getUI().statusBarMenuOnlyUsage).toEqual([])

  const operations = {
    state,
    getUI,
    removeRetainedBlob: () => {},
    setActiveView: () => false,
    scheduleSave: () => {},
    notifyUIChanged: () => {}
  }
  updatePersistedUI(operations, {
    statusBarItems: ['codex', 'cursor'],
    statusBarMenuOnlyUsage: ['cursor', 'cursor']
  })
  updatePersistedUI(operations, { statusBarUsageMode: 'compact' })
  expect(getUI()).toMatchObject({
    statusBarItems: ['codex', 'cursor'],
    statusBarMenuOnlyUsage: ['cursor']
  })
})
