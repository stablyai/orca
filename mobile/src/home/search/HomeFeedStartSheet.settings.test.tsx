import { createElement, type ReactNode } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { HomeSideChatBotRow } from '../bots/use-start-home-bot-side-chat'

// Only the sheet's wiring is under test: every bot list it shows offers no settings, by long press
// or screen reader action.
vi.mock('react-native', () => ({
  View: 'View',
  ScrollView: 'ScrollView',
  Text: 'Text',
  StyleSheet: { create: (styles: unknown) => styles }
}))
vi.mock('../../components/controls/MobileSearchField', () => ({
  MobileSearchField: 'MobileSearchField'
}))
vi.mock('./feed-start-actions', () => ({ feedStartActions: () => [] }))
vi.mock('../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: (props: { children: ReactNode }) => props.children,
  PushLevels: (props: { children: ReactNode }) => props.children
}))
vi.mock('../../components/bottom-drawer/use-bottom-drawer-follow-up', () => ({
  useBottomDrawerFollowUp: () => ({ drawerProps: {}, closeThen: (action: () => void) => action() })
}))
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: (props: { children: ReactNode }) => props.children,
  ListRow: 'ListRow',
  SectionHeader: 'SectionHeader'
}))
vi.mock('../../components/nav-bar/SheetHeader', () => ({ SheetHeader: 'SheetHeader' }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../theme/mobile-theme', () => ({ spacing: { xs: 4 }, type: { body: {} }, radii: {} }))
vi.mock('../../theme/themed-styles', () => ({
  useThemedStyles: () => ({}),
  themedStyleSheet: () => ({})
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('../home-list-styles', () => ({ homeListStylesSheet: {} }))
vi.mock('../bots/MobileHomeBotRow', () => ({
  MobileHomeBotRows: 'MobileHomeBotRows',
  spansComputers: () => false
}))

const { HomeFeedStartSheet } = await import('./HomeFeedStartSheet')

const bots = ['a', 'b', 'c', 'd'].map(
  (key) => ({ key, placeKey: 'p', title: key, hostLabel: 'host' }) as unknown as HomeSideChatBotRow
)

describe('Feed Start sheet bot rows', () => {
  it('turns the settings off on the quick list and on All bots', () => {
    const onStartSideChat = vi.fn()
    let tree: ReturnType<typeof create> | undefined
    act(() => {
      tree = create(
        createElement(HomeFeedStartSheet, {
          visible: true,
          onClose: () => {},
          bots,
          onStartSideChat
        })
      )
    })
    const lists = () => tree!.root.findAllByType('MobileHomeBotRows' as never)
    expect(lists()).toHaveLength(1)
    expect(lists()[0].props.settings).toBe(false)
    expect(lists()[0].props.onLongPress).toBeUndefined()

    const allBots = tree!.root
      .findAllByType('ListRow' as never)
      .find((row) => row.props.title === 'All bots')
    act(() => allBots?.props.onPress())
    expect(lists()).toHaveLength(1)
    expect(lists()[0].props.settings).toBe(false)
    expect(lists()[0].props.onLongPress).toBeUndefined()
    expect(lists()[0].props.rows).toHaveLength(4)

    // A row still starts a side chat with that bot.
    act(() => lists()[0].props.onOpen({ key: 'b' }))
    expect(onStartSideChat).toHaveBeenCalledWith(bots[1])
  })
})
