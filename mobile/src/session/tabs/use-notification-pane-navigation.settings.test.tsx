import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botSettingsPaneKey } from '../../bots/bot-items-page-host'
import type { MobileSessionTab } from './mobile-session-tabs'

// A bot's settings open over its chat: the session still selects the chat their pane key names.
let mockRequest: { value: string } | null = null
const lookedUp: string[] = []
vi.mock('../use-session-route-request', () => ({ useSessionRouteRequest: () => mockRequest }))
vi.mock('../session-pane-intent', () => ({ SESSION_PANE_INTENT_PARAM: 'paneIntent' }))
vi.mock('../../terminal/session/streaming/mobile-terminal-stream-subscribe', () => ({
  setPendingOpenTarget: vi.fn()
}))
vi.mock(
  '../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding',
  () => ({ isStructuredAgentId: () => false })
)
vi.mock('../../../../src/shared/agent-session/view/structured-session-notification-pane', () => ({
  structuredSessionIdFromNotificationPane: () => null
}))
vi.mock('./notification-pane-tab', () => ({
  notificationPaneTab: (tabs: readonly MobileSessionTab[], paneKey: string) => {
    lookedUp.push(paneKey)
    return tabs.find((tab) => tab.id === paneKey)
  }
}))

const { useNotificationPaneNavigation } = await import('./use-notification-pane-navigation')

const chatTab = { id: 'chat:abc', type: 'terminal' } as unknown as MobileSessionTab

const mounted: ReactTestRenderer[] = []
afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => renderer.unmount())
  }
  mockRequest = null
  lookedUp.length = 0
})

/** The session's tab a pane request selects, with its chat tab listed. */
function selectedFor(paneKey: string) {
  mockRequest = { value: paneKey }
  const switchSessionTab = vi.fn()
  function Session() {
    useNotificationPaneNavigation({
      sessionTabs: [chatTab],
      terminalsLoaded: true,
      switchSessionTab
    })
    return null
  }
  act(() => {
    mounted.push(create(createElement(Session)))
  })
  return switchSessionTab
}

describe("a bot's settings pane request in its session", () => {
  it('selects the chat beneath the settings', () => {
    const switchSessionTab = selectedFor(botSettingsPaneKey('chat:abc'))
    expect(lookedUp).toEqual(['chat:abc'])
    expect(switchSessionTab).toHaveBeenCalledWith(chatTab)
  })

  it('selects no tab for settings that name no chat, as for the Items page', () => {
    const switchSessionTab = selectedFor(botSettingsPaneKey())
    expect(lookedUp).toEqual([])
    expect(switchSessionTab).not.toHaveBeenCalled()
  })

  it('still selects a chat its key names directly', () => {
    const switchSessionTab = selectedFor('chat:abc')
    expect(switchSessionTab).toHaveBeenCalledWith(chatTab)
  })
})
