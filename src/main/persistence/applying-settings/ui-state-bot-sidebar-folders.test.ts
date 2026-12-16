import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI } from './ui-state-update'

it('keeps bot sidebar folders across a later UI write and drops a broken saved layout', () => {
  const state = getDefaultPersistedState('/profile')
  const update = (updates: Partial<PersistedUIState>) =>
    updatePersistedUI(
      {
        state,
        removeRetainedBlob: () => {},
        setActiveView: () => false,
        getUI: () => state.ui,
        scheduleSave: () => {},
        notifyUIChanged: () => {}
      },
      updates
    )
  const read = () => getPersistedUI(state, state.ui.activeView)

  expect(read().botSidebarFolders).toEqual({ folders: [], membership: {} })
  update({
    botSidebarFolders: {
      folders: [{ id: 'work', name: 'Work', collapsed: true }],
      membership: { 'local/a': 'work', 'local/b': 'missing' }
    }
  })
  update({ sidebarProjectsFirst: true })
  expect(read().botSidebarFolders).toEqual({
    folders: [{ id: 'work', name: 'Work', collapsed: true }],
    membership: { 'local/a': 'work' }
  })
  expect(read().sidebarProjectsFirst).toBe(true)

  Reflect.set(state.ui, 'botSidebarFolders', { folders: [{ id: 'bad id', name: 'Nope' }] })
  expect(read().botSidebarFolders).toEqual({ folders: [], membership: {} })
})
