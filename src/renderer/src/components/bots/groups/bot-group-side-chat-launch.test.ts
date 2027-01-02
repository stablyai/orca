import { expect, it } from 'vitest'
import { botGroupSideChatLaunch } from './bot-group-side-chat-launch'

it('creates the fork in the bot workspace and opens it beside the local room', () => {
  expect(
    botGroupSideChatLaunch('local', 'folder:bot-home', 'folder:group-home', 'room-tab')
  ).toEqual({
    worktreeId: 'folder:bot-home',
    surface: { worktreeId: 'folder:group-home', tabId: 'room-tab' }
  })
})

it('does not offer a cross-workspace room surface on a paired host', () => {
  expect(
    botGroupSideChatLaunch('environment', 'folder:bot-home', 'folder:group-home', 'room-tab')
  ).toBeNull()
})
