import { expect, it } from 'vitest'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { MobileSessionTab } from './mobile-session-tabs'
import { liveItemPaneKey, liveItemTab, notificationPaneTab } from './notification-pane-tab'

it('resolves a chat notification by conversation identity when its legacy tab id was reused', () => {
  const reused: MobileSessionTab = {
    type: 'agent-session',
    id: 'structured-agent-session-side-chat',
    sessionId: 'new-conversation',
    agent: 'claude',
    title: 'Another chat',
    isActive: true
  }
  const sideChat: MobileSessionTab = {
    ...reused,
    id: 'new-side-slot',
    sessionId: 'side-chat',
    title: 'Release check',
    isActive: false
  }
  const paneKey = chatPaneKey('side-chat')

  expect(notificationPaneTab([reused, sideChat], paneKey)).toBe(sideChat)
  const live = liveItemPaneKey(paneKey)
  expect(liveItemTab([reused], live)).toBeNull()
  expect(liveItemTab([reused, sideChat], live)).toBe(sideChat)
  expect(liveItemTab([sideChat, { ...sideChat, id: 'duplicate' }], live)).toBeNull()
  expect(liveItemTab([reused], paneKey)).toBeUndefined()
  // With the real tab closed, the caller can reopen the conversation from the pane key.
  expect(notificationPaneTab([reused], paneKey)).toBeUndefined()
})

it('refuses a replacement terminal at the confirmed split address', () => {
  const leafId = '00000000-0000-4000-8000-000000000001'
  const tab: MobileSessionTab = {
    type: 'terminal',
    id: 'tab',
    leafId,
    terminal: 'term-a',
    isActive: false,
    title: 'Shell'
  }
  const key = liveItemPaneKey('tab:' + leafId, 'term-a')
  expect(liveItemTab([tab], key)).toBe(tab)
  expect(liveItemTab([{ ...tab, terminal: 'term-b' }], key)).toBeNull()
})
