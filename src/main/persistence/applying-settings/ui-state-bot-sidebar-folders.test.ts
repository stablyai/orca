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

it('rebases a stale folder collapse onto a move that landed first', () => {
  const state = getDefaultPersistedState('/profile')
  const update = (updates: Parameters<typeof updatePersistedUI>[1]) =>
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
  const base = {
    folders: [{ id: 'work', name: 'Work', collapsed: false }],
    membership: {}
  }
  update({ botSidebarFolders: base, botSidebarFoldersBase: { folders: [], membership: {} } })
  update({
    botSidebarFolders: {
      folders: base.folders,
      membership: { 'local/review': 'work' }
    },
    botSidebarFoldersBase: base
  })
  update({
    botSidebarFolders: {
      folders: [{ id: 'work', name: 'Work', collapsed: true }],
      membership: {}
    },
    botSidebarFoldersBase: base
  })
  expect(getPersistedUI(state, state.ui.activeView).botSidebarFolders).toEqual({
    folders: [{ id: 'work', name: 'Work', collapsed: true }],
    membership: { 'local/review': 'work' }
  })
  expect(state.ui).not.toHaveProperty('botSidebarFoldersBase')
})
