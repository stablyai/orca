import { createElement, type ReactNode } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../bots/bot-items-page-host'
import type { HomeBotRow } from './bots/home-bot-rows'

// Home's bot opener hands the host's late answer a check that Home is still shown.
const openBotHome = vi.fn()
// Home blurs as another screen comes over it; the test blurs it by hand.
const blurs: (() => void)[] = []
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return {
    useFocusEffect: (effect: () => (() => void) | undefined) =>
      useEffect(() => {
        const blur = effect()
        if (blur) {
          blurs.push(blur)
        }
        return blur
      }, [effect])
  }
})
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))
vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  View: 'View'
}))
vi.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: 'GestureHandlerRootView'
}))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../account/phone-account', () => ({
  startsWithSignIn: () => false,
  usePhoneAccountState: () => null
}))
vi.mock('../account/screens/AccountStartScreen', () => ({
  AccountStartScreen: 'AccountStartScreen'
}))
vi.mock('../accounts/use-open-mobile-accounts', () => ({ useOpenMobileAccounts: () => vi.fn() }))
vi.mock('../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('../components/sheets/ConfirmModal', () => ({ ConfirmModal: 'ConfirmModal' }))
vi.mock('../host-list-action-sheet-actions', () => ({ getHostListActionSheetActions: () => [] }))
vi.mock('../platform/haptics/haptics', () => ({
  triggerError: vi.fn(),
  triggerMediumImpact: vi.fn()
}))
vi.mock('../dictation/mobile-dictation-host-context', () => ({
  useMobileDictationClearance: () => {}
}))
vi.mock('../agents/use-agent-list-row-actions', () => ({
  useAgentListRowActions: () => ({ handlers: {}, sheet: null })
}))
vi.mock('../automations/use-open-mobile-automations', () => ({
  useOpenMobileAutomations: () => vi.fn()
}))
vi.mock('../theme/mobile-theme', () => ({ spacing: { lg: 16, md: 12, xl: 24 } }))
vi.mock('../theme/themed-styles', () => ({
  useThemedStyles: () => ({}),
  themedStyleSheet: () => ({})
}))
vi.mock('../transport/connection/host-client-hooks', () => ({
  useDisconnectHostClient: () => vi.fn(),
  useForceReconnect: () => vi.fn(),
  useForgetHostClient: () => vi.fn()
}))
vi.mock('../transport/hosts/host-endpoint-label', () => ({ hostEndpointLabel: () => '' }))
vi.mock('../transport/hosts/home-host-auto-connect', () => ({
  resolveHomeHostConnectionState: () => 'disconnected'
}))
vi.mock('../host-catalog/host-removal-lifecycle', () => ({ removeHostAndCloseClient: vi.fn() }))
vi.mock('../host-catalog/host-store', () => ({ loadHostCatalog: vi.fn() }))
vi.mock('../host-screen/identity/use-open-mobile-host-edit', () => ({
  useOpenMobileHostEdit: () => vi.fn()
}))
vi.mock('../transport/connection/mobile-connection-path-label', () => ({
  mobileConnectionPathLabel: () => ''
}))
vi.mock('../new-workspace/new-workspace-overlay-route', () => ({
  newWorkspaceOverlayHref: () => ''
}))
vi.mock('../pairing/pasted-pairing-code', () => ({ handOffPastedPairingCode: vi.fn() }))
vi.mock('./use-mobile-home-data', () => ({
  useMobileHomeData: () => ({
    hostCatalog: [{ id: 'mac' }],
    hostCatalogLoaded: true,
    hostCatalogAuthoritative: true,
    sortedHosts: [],
    applyAgentActivity: vi.fn(),
    router: { push: vi.fn() },
    setHostCatalog: vi.fn(),
    bots: { rows: [] },
    allClients: [],
    hostConnections: {},
    hostStates: {},
    connectedHosts: [],
    agentsNeedingYou: [],
    botAsks: 0,
    activityNeedsYou: 0,
    autoConnectHostIds: [],
    hostLastConnected: {}
  })
}))
vi.mock('./use-home-spare-page', () => ({ useHomeSparePage: () => {} }))
vi.mock('./tabs/home-tabs', () => ({ HOME_TABS: ['feed', 'bots'] }))
vi.mock('./tabs/MobileHomeActivityTab', () => ({ MobileHomeActivityTab: 'MobileHomeActivityTab' }))
vi.mock('./tabs/MobileHomeAgentsTab', () => ({ MobileHomeAgentsTab: 'MobileHomeAgentsTab' }))
vi.mock('./tabs/use-home-sessions-segment', () => ({
  useHomeSessionsSegment: () => ({ seeAllAgents: vi.fn(), segment: 'all', setSegment: vi.fn() })
}))
vi.mock('./tabs/MobileHomeAutomationsTab', () => ({
  MobileHomeAutomationsTab: 'MobileHomeAutomationsTab'
}))
vi.mock('./tabs/MobileHomeBotsTab', () => ({ MobileHomeBotsTab: 'MobileHomeBotsTab' }))
vi.mock('./bots/HomeNewBotSheet', () => ({ HomeNewBotSheet: 'HomeNewBotSheet' }))
vi.mock('./bots/home-bot-rows', () => ({ homeNewBotComputers: () => [] }))
vi.mock('../bots/bot-group-room-host', () => ({ botGroupRouteHref: () => '' }))
vi.mock('../bots/use-open-bot-home', () => ({ useOpenBotHome: () => openBotHome }))
vi.mock('./tabs/MobileHomeFab', () => ({ MobileHomeFab: 'MobileHomeFab' }))
vi.mock('./tabs/MobileHomeFeedTab', () => ({ MobileHomeFeedTab: 'MobileHomeFeedTab' }))
vi.mock('./tabs/MobileHomeNavigation', () => ({ MobileHomeNavigation: 'MobileHomeNavigation' }))
vi.mock('./tabs/MobileHomeTabBar', () => ({
  HomeTabBarUnderKeyboard: (props: { children: ReactNode }) => props.children,
  HomeTabPane: (props: { children: ReactNode }) => props.children
}))
vi.mock('./tabs/MobileHomeUsageTab', () => ({ MobileHomeUsageTab: 'MobileHomeUsageTab' }))

const { MobileHomeScreen } = await import('./MobileHomeScreen')

const row = {
  kind: 'bot',
  key: 'mac\nbot:b1',
  title: 'Scout',
  bot: { id: 'b1' },
  pairedHostId: 'mac',
  executionHost: 'local'
} as unknown as HomeBotRow

describe("Home's bot opener", () => {
  it('hands each open a check that turns false once Home blurs', () => {
    let tree: ReturnType<typeof create> | undefined
    act(() => {
      tree = create(createElement(MobileHomeScreen))
    })
    const feed = tree!.root.findByType('MobileHomeFeedTab' as never).props
    act(() => feed.onOpenBot(row, BOT_SETTINGS_OPEN_PANE_KEY))
    expect(openBotHome).toHaveBeenCalledTimes(1)
    const [place, bot, options] = openBotHome.mock.calls[0] as [
      unknown,
      unknown,
      { paneKey?: string; current?: () => boolean }
    ]
    expect(place).toBe(row)
    expect(bot).toBe((row as { bot: unknown }).bot)
    expect(options.paneKey).toBe(BOT_SETTINGS_OPEN_PANE_KEY)
    expect(options.current?.()).toBe(true)
    // Another screen comes over Home while the host is still starting Home Chat.
    act(() => {
      for (const blur of blurs.splice(0)) {
        blur()
      }
    })
    expect(options.current?.()).toBe(false)
    // A plain open carries the check too.
    act(() => feed.onOpenBot(row))
    const plain = openBotHome.mock.calls[1]?.[2] as { paneKey?: string; current?: () => boolean }
    expect(plain.paneKey).toBeUndefined()
    expect(plain.current).toBeTypeOf('function')
    act(() => tree!.unmount())
  })
})
