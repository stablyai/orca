import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  botItemsPageKey,
  botSettingsPaneKey,
  useBotItemsPageOpen,
  usePublishBotItemsPage
} from '../bots/bot-items-page-host'
import type { BotPanelOpen } from '../bots/MobileBotPanel'
import { makeBotScope, makeRouteBot } from './mobile-session-bot.test-fixture'
import { useMobileSessionBot } from './use-mobile-session-bot'

let mockRouteRequest: { value: string } | null = null

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../platform/haptics/haptics', () => ({ triggerError: vi.fn() }))
vi.mock('../bots/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('./use-session-route-request', () => ({
  useSessionRouteRequest: (param: string) => (param === 'paneKey' ? mockRouteRequest : null)
}))
vi.mock('../bots/use-route-bot', () => ({ useRouteBot: () => makeRouteBot() }))
vi.mock('../worktree/execution-hosts/use-workspace-client', () => ({
  useRouteCapability: () => true
}))
vi.mock('../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'update' })
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? _key
}))
vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined,
  workspaceRouteHref: (href: string) => href
}))
vi.mock('../navigation/host-stack-navigation', () => ({ ITEM_ONLY_PARAM: 'itemOnly' }))
vi.mock('../hooks/use-now', () => ({ useNow: () => 0 }))
vi.mock('./use-open-mobile-session', () => ({ useOpenMobileSession: () => vi.fn() }))

const mounted: ReactTestRenderer[] = []
afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => renderer.unmount())
  }
  mockRouteRequest = null
})

/** What the Items page pushed for `paneKey` opens on. */
function pushedOpen(paneKey: string): BotPanelOpen | null {
  mockRouteRequest = { value: paneKey }
  const handlePanelTap = vi.fn()
  function Session() {
    useMobileSessionBot(makeBotScope({ worktreeId: 'wt-1', handlePanelTap }))
    usePublishBotItemsPage(botItemsPageKey('host-1', 'wt-1'), () => null)
    return null
  }
  act(() => {
    mounted.push(create(createElement(Session)))
  })
  const at = (handlePanelTap.mock.calls[0]?.[1] as { at?: string } | undefined)?.at
  if (!at) {
    return null
  }
  let open: BotPanelOpen | null = null
  function Page() {
    open = useBotItemsPageOpen(at)
    return null
  }
  act(() => {
    mounted.push(create(createElement(Page)))
  })
  return open
}

describe("a bot row's settings pane key", () => {
  it('opens settings over the chat beneath, so their Back returns to it', () => {
    expect(pushedOpen(botSettingsPaneKey('chat:abc'))).toEqual({
      settings: undefined,
      fromChat: true
    })
  })
})
