import { expect, it } from 'vitest'
import { ViewedChatHistory } from './viewed-chat-history'

it('counts tabs open at host start as shown, and never prunes the chat being subscribed', () => {
  const subscribed = new Set<string>()
  const openTabs = new Set(['restored'])
  const history = new ViewedChatHistory((id) => subscribed.has(id) || openTabs.has(id), openTabs)
  // A window that outlived a host restart still holds `restored` loaded, though it hasn't resubscribed.
  expect(history.has('restored')).toBe(true)
  expect(history.has('never-open')).toBe(false)

  // Fill to the prune threshold with closed chats; the 64th note prunes while its own subscriber isn't registered.
  for (let i = 0; i < 62; i += 1) {
    history.note(`closed-${i}`)
  }
  history.note('new-tab')
  openTabs.add('new-tab')
  expect(history.has('new-tab')).toBe(true)
  expect(history.has('closed-0')).toBe(false)
})
