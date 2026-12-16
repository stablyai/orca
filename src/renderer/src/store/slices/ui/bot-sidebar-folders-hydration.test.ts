import { expect, it } from 'vitest'
import type { BotSidebarFolders } from '../../../../../shared/bots/bot-sidebar-folders'
import { chooseBotSidebarFoldersOnSync } from './bot-sidebar-folders-hydration'

const older: BotSidebarFolders = {
  folders: [{ id: 'work', name: 'Work', collapsed: false }],
  membership: {}
}
const newer: BotSidebarFolders = {
  folders: [{ id: 'work', name: 'Work', collapsed: false }],
  membership: { 'local/review': 'work' }
}
const otherWindow: BotSidebarFolders = {
  folders: [{ id: 'home', name: 'Home', collapsed: true }],
  membership: {}
}

it('keeps the local folder layout while a save is still in flight', () => {
  expect(
    chooseBotSidebarFoldersOnSync({
      sync: true,
      pending: true,
      incoming: older,
      local: newer,
      sent: [older, newer]
    })
  ).toEqual(newer)
})

it('ignores an echo of an older folder snapshot after a newer one was sent', () => {
  expect(
    chooseBotSidebarFoldersOnSync({
      sync: true,
      pending: false,
      incoming: older,
      local: newer,
      sent: [older, newer]
    })
  ).toEqual(newer)
})

it('accepts a folder layout this window did not send', () => {
  expect(
    chooseBotSidebarFoldersOnSync({
      sync: true,
      pending: false,
      incoming: otherWindow,
      local: newer,
      sent: [older, newer]
    })
  ).toEqual(otherWindow)
})

it('uses the saved layout on startup even when it differs from the renderer', () => {
  expect(
    chooseBotSidebarFoldersOnSync({
      sync: false,
      pending: true,
      incoming: older,
      local: newer,
      sent: [newer]
    })
  ).toEqual(older)
})
