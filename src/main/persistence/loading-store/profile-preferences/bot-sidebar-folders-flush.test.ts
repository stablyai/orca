import { expect, it } from 'vitest'
import type { BotSidebarFolderState } from '../../../../shared/bots/bot-sidebar-folders'
import { fixture } from '../profile-writing/profile-state-delayed-authority-fixture'

it('acknowledges bot folders after the profile commits and keeps failed changes retryable', async () => {
  const { store, authority, readState } = await fixture()
  const folders: BotSidebarFolderState = {
    folders: [{ id: 'folder-1', name: 'Research', parentId: null }],
    placements: { 'bot-1': 'folder-1' }
  }
  const pending = authority.pause()
  const save = store.updateBotSidebarFoldersAndFlush(folders)
  try {
    await expect(Promise.race([save, pending.started.promise])).resolves.toBeUndefined()
    expect(readState().ui.botSidebarFolders).toBeUndefined()
  } finally {
    pending.finish.resolve()
  }
  await expect(save).resolves.toEqual(folders)
  expect(readState().ui.botSidebarFolders).toEqual(folders)

  const renamed: BotSidebarFolderState = {
    ...folders,
    folders: [{ id: 'folder-1', name: 'Projects', parentId: null }]
  }
  authority.failNextWrite()
  await expect(store.updateBotSidebarFoldersAndFlush(renamed)).rejects.toThrow(
    'profile_state_write_failed'
  )
  expect(store.getUI().botSidebarFolders).toEqual(folders)
  expect(readState().ui.botSidebarFolders).toEqual(folders)

  await expect(store.updateBotSidebarFoldersAndFlush(renamed)).resolves.toEqual(renamed)
  expect(readState().ui.botSidebarFolders).toEqual(renamed)
})
