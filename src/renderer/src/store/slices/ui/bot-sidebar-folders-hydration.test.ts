import { expect, it } from 'vitest'
import type { BotSidebarFolders } from '../../../../../shared/bots/bot-sidebar-folders'
import {
  chooseBotSidebarFoldersOnSync,
  resolveBotSidebarFoldersWrite
} from './bot-sidebar-folders-hydration'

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

it('rolls the latest rejected write back and leaves a newer edit on screen', () => {
  expect(
    resolveBotSidebarFoldersWrite({
      latest: true,
      ok: false,
      shown: inWork,
      persisted: noFolder,
      base: noFolder
    })
  ).toEqual({ shown: noFolder, persisted: noFolder, reportFailure: true })
  expect(
    resolveBotSidebarFoldersWrite({
      latest: false,
      ok: false,
      shown: inWork,
      persisted: noFolder,
      base: noFolder
    }).shown
  ).toEqual(inWork)
})

it('shows the layout main kept when this window’s write was rebased', () => {
  const kept = {
    folders: [{ id: 'work', name: 'Work', collapsed: true }],
    membership: { 'local/review': 'work' }
  }
  expect(
    resolveBotSidebarFoldersWrite({
      latest: true,
      ok: true,
      shown: noFolder,
      persisted: inWork,
      base: inWork,
      authoritative: kept
    }).shown
  ).toEqual(kept)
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
