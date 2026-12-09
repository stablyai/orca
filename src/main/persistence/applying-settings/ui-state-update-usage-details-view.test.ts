import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI } from './ui-state-update'

it('merges per-agent usageDetailsViewByAgent patches so concurrent clients keep sibling preferences', () => {
  const state = getDefaultPersistedState('/profile')
  const ops = {
    state,
    removeRetainedBlob: () => {},
    setActiveView: () => false,
    getUI: () => state.ui,
    scheduleSave: () => {},
    notifyUIChanged: () => {}
  }

  updatePersistedUI(ops, { usageDetailsViewByAgent: { codex: 'trend' } })
  updatePersistedUI(ops, { usageDetailsViewByAgent: { claude: 'pace' } })

  expect(state.ui.usageDetailsViewByAgent).toEqual({ codex: 'trend', claude: 'pace' })

  updatePersistedUI(ops, { usageDetailsViewByAgent: { codex: 'ring' } })
  expect(state.ui.usageDetailsViewByAgent).toEqual({ codex: 'ring', claude: 'pace' })
})

it('heals invalid stored usage details views on an unrelated update so reads and writes agree', () => {
  const state = getDefaultPersistedState('/profile')
  Object.assign(state.ui, { usageDetailsView: 'future-mode', usageDetailsViewByAgent: null })
  const ops = {
    state,
    removeRetainedBlob: () => {},
    setActiveView: () => false,
    getUI: () => getPersistedUI(state, state.ui.activeView),
    scheduleSave: () => {},
    notifyUIChanged: () => {}
  }

  updatePersistedUI(ops, { sidebarOpen: state.ui.sidebarOpen })
  expect(state.ui.usageDetailsView).toBe('ring')
  expect(state.ui.usageDetailsViewByAgent).toEqual({})
})
