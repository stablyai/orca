import { createElement, type ReactNode } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from '../bots/home-bot-rows'

// Feed holds one menu for a bot's long press, in its strip and in its search's results alike.
let searchProps: { onLongPressBot?: (row: HomeBotRow, leave?: () => void) => void } = {}
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('../../bots/use-open-bot-home', () => ({ useOpenBotHome: () => () => {} }))
vi.mock('lucide-react-native', () => ({ Settings: 'Settings' }))
vi.mock('react-native', () => ({
  Animated: { ScrollView: 'ScrollView' },
  RefreshControl: 'RefreshControl'
}))
vi.mock('react-native-reanimated', () => {
  const fade = { duration: () => fade, easing: () => fade, reduceMotion: () => fade }
  return {
    default: { View: 'AnimatedView' },
    FadeIn: fade,
    ReduceMotion: { Never: 'never' },
    withTiming: () => 0
  }
})
vi.mock('../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: 'ActionSheetModal'
}))
vi.mock('../../components/nav-bar/NavBarButton', () => ({ NavBarButton: 'NavBarButton' }))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => true }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../layout/responsive-layout', () => ({
  useResponsiveLayout: () => ({ isWideLayout: false, contentMaxWidth: 0 })
}))
vi.mock('../../host-catalog/host-list-load-sharing', () => ({
  peekSettledHostList: () => undefined
}))
vi.mock('../../theme/mobile-theme', () => ({ spacing: { lg: 16 } }))
vi.mock('../../theme/themed-styles', () => ({
  useThemedStyles: () => ({}),
  themedStyleSheet: () => ({})
}))
vi.mock('../MobileHomeAppUpdateCard', () => ({
  MobileHomeAppUpdateCard: 'MobileHomeAppUpdateCard'
}))
vi.mock('../MobileHomeEmptyState', () => ({ MobileHomeEmptyState: 'MobileHomeEmptyState' }))
vi.mock('../MobileHomeHostList', () => ({ MobileHomeHostList: 'MobileHomeHostList' }))
vi.mock('../MobileHomeAppMoveBanner', () => ({
  MobileHomeAppMoveBanner: 'MobileHomeAppMoveBanner'
}))
vi.mock('./FeedSkeletonRows', () => ({ FeedSkeletonRows: 'FeedSkeletonRows' }))
vi.mock('../MobileHomeFeedAgents', () => ({
  FEED_WORKING_SHOWN: 3,
  MobileHomeFeedAgents: 'MobileHomeFeedAgents'
}))
vi.mock('../bots/MobileHomeBotStrip', () => ({ MobileHomeBotStrip: 'MobileHomeBotStrip' }))
vi.mock('../feed-preview-layout', () => ({
  recordFeedPreviewLayout: () => {},
  useDelayedReveal: () => true,
  useLatch: (value: boolean) => value,
  usePreviewLayout: () => ({}),
  useWaitOver: () => true
}))
vi.mock('./home-tabs', () => ({ HOME_EASE_OUT: 'ease' }))
vi.mock('./MobileHomeTabHeader', () => ({
  MobileHomeTabHeader: 'MobileHomeTabHeader',
  useMobileHomeTabTitle: () => ({ scrollProps: {} })
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('../search/FeedSearch', () => ({
  FeedSearch: (props: {
    children: ReactNode
    onLongPressBot?: (row: HomeBotRow, leave?: () => void) => void
  }) => {
    searchProps = props
    return props.children
  }
}))

// Feed starts its section motion a frame after it shows.
vi.stubGlobal('requestAnimationFrame', () => 0)
vi.stubGlobal('cancelAnimationFrame', () => {})

const { MobileHomeFeedTab } = await import('./MobileHomeFeedTab')

const bot = (id: string, title: string, fields: object = {}) =>
  ({
    kind: 'bot',
    key: `mac\nbot:${id}`,
    title,
    takesSettings: true,
    ...fields
  }) as unknown as HomeBotRow

function renderFeed(rows: readonly HomeBotRow[], onOpenBot = vi.fn()) {
  const element = (bots: readonly HomeBotRow[]) =>
    createElement(MobileHomeFeedTab, {
      data: {
        hostCatalogLoaded: true,
        hostCatalog: [{ id: 'mac' }],
        hostCatalogAuthoritative: true,
        bots: { rows: bots, firstListed: true },
        activePending: false,
        needsYou: { asks: [], askingBotIds: new Set(), loading: false },
        agentList: { now: 0 },
        activeAgents: [],
        sortedHosts: [],
        sortedHostCatalog: [],
        refreshAgents: async () => {}
      },
      active: true,
      onOpenBot,
      bottomInset: 0,
      barHeight: 0
    } as never)
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(element(rows))
  })
  return {
    strip: () => tree!.root.findByType('MobileHomeBotStrip' as never).props,
    sheets: () => tree!.root.findAllByType('ActionSheetModal' as never),
    sheet: () => tree!.root.findByType('ActionSheetModal' as never).props,
    rerender: (bots: readonly HomeBotRow[]) => act(() => tree!.update(element(bots)))
  }
}

describe("Feed's bot menu", () => {
  it("shows the strip's long-pressed bot by name, and Settings open that bot's settings", () => {
    const onOpenBot = vi.fn()
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const feed = renderFeed([scout, pilot], onOpenBot)
    expect(feed.sheets()).toHaveLength(1)
    expect(feed.sheet().visible).toBe(false)
    act(() => feed.strip().onLongPress(pilot))
    expect(feed.sheet().visible).toBe(true)
    expect(feed.sheet().title).toBe('Pilot')
    expect(feed.sheet().actions[0].label).toBe('Settings')
    act(() => feed.sheet().actions[0].onPress())
    expect(onOpenBot).toHaveBeenCalledTimes(1)
    expect(onOpenBot).toHaveBeenCalledWith(pilot, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it("is the same menu for a bot found by Feed's search", () => {
    const onOpenBot = vi.fn()
    const scout = bot('a', 'Scout')
    const feed = renderFeed([scout], onOpenBot)
    expect(searchProps.onLongPressBot).toBe(feed.strip().onLongPress)
    act(() => searchProps.onLongPressBot?.(scout))
    expect(feed.sheet().title).toBe('Scout')
    act(() => feed.sheet().actions[0].onPress())
    expect(onOpenBot).toHaveBeenCalledWith(scout, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it("leaves Feed's search as the menu a found bot showed opens its settings, as a tap does", () => {
    const onOpenBot = vi.fn()
    const leave = vi.fn()
    const scout = bot('a', 'Scout')
    const feed = renderFeed([scout], onOpenBot)
    act(() => searchProps.onLongPressBot?.(scout, leave))
    // Shown, the search stays: only opening the settings leaves it.
    expect(leave).not.toHaveBeenCalled()
    act(() => feed.sheet().actions[0].onPress())
    expect(leave).toHaveBeenCalledTimes(1)
    expect(onOpenBot).toHaveBeenCalledWith(scout, BOT_SETTINGS_OPEN_PANE_KEY)
    // The strip's long press has no search to leave.
    act(() => feed.strip().onLongPress(scout))
    act(() => feed.sheet().actions[0].onPress())
    expect(leave).toHaveBeenCalledTimes(1)
    expect(onOpenBot).toHaveBeenCalledTimes(2)
  })

  it('closes, opening nothing, once the bot goes while it shows', () => {
    const onOpenBot = vi.fn()
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const feed = renderFeed([scout, pilot], onOpenBot)
    act(() => feed.strip().onLongPress(pilot))
    const press = feed.sheet().actions[0].onPress
    feed.rerender([scout])
    expect(feed.sheet().visible).toBe(false)
    act(() => press())
    expect(onOpenBot).not.toHaveBeenCalled()
  })
})
