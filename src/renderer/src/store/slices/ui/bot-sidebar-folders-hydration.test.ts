import { expect, it } from 'vitest'
import type { BotSidebarFolders } from '../../../../../shared/bots/bot-sidebar-folders'
import { chooseBotSidebarFoldersOnSync } from './bot-sidebar-folders-hydration'

const noFolder: BotSidebarFolders = {
  folders: [{ id: 'work', name: 'Work', collapsed: false }],
  membership: {}
}
const inWork: BotSidebarFolders = {
  folders: [{ id: 'work', name: 'Work', collapsed: false }],
  membership: { 'local/review': 'work' }
}

it('keeps the local folder layout while a save is still in flight', () => {
  expect(
    chooseBotSidebarFoldersOnSync({
      sync: true,
      pending: true,
      incoming: noFolder,
      local: inWork
    })
  ).toEqual(inWork)
})

it('accepts a later edit that restores a value this window saved earlier', () => {
  expect(
    chooseBotSidebarFoldersOnSync({
      sync: true,
      pending: false,
      incoming: inWork,
      local: noFolder
    })
  ).toEqual(inWork)
})

it('uses the saved layout on startup even when a save was in flight', () => {
  expect(
    chooseBotSidebarFoldersOnSync({
      sync: false,
      pending: true,
      incoming: noFolder,
      local: inWork
    })
  ).toEqual(noFolder)
})
