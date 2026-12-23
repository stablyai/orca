import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { HomeBotRow } from './home-bot-rows'

// The Bots tab's list holds one menu for its rows' long press; the row's own part is tested beside it.
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('../../bots/use-open-bot-home', () => ({ useOpenBotHome: () => () => {} }))
vi.mock('lucide-react-native', () => ({ Settings: 'Settings' }))
vi.mock('../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: 'ActionSheetModal'
}))
vi.mock('../../components/motion/AutoHeight', () => ({ Presence: 'Presence' }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../MobileHomeSectionHeading', () => ({
  MobileHomeSectionHeading: 'MobileHomeSectionHeading'
}))
vi.mock('./MobileHomeBotFace', () => ({ botFaceState: () => 'idle' }))
vi.mock('./MobileHomeBotFolderRow', () => ({ MobileHomeBotFolderRow: 'MobileHomeBotFolderRow' }))
vi.mock('./MobileHomeBotListRow', () => ({ MobileHomeBotListRow: 'MobileHomeBotListRow' }))
vi.mock('./MobileHomeBotRow', () => ({ sameNameKeys: () => new Set() }))

const { MobileHomeBotsList } = await import('./MobileHomeBotsList')

const bot = (id: string, title: string, fields: object = {}) =>
  ({
    kind: 'bot',
    key: `mac\nbot:${id}`,
    title,
    activityAt: 0,
    takesSettings: true,
    ...fields
  }) as unknown as HomeBotRow

/** The list over `rows`; a search shows `rows` alone out of `listedRows`, every bot it has. */
function renderList(rows: readonly HomeBotRow[], onOpen = vi.fn()) {
  const element = (shown: readonly HomeBotRow[], listed = shown, narrowed = false) =>
    createElement(MobileHomeBotsList, {
      rows: shown,
      listedRows: listed,
      folders: [],
      query: '',
      narrowed,
      asks: new Map(),
      askCount: 0,
      askingBotIds: new Set<string>(),
      underInvites: false,
      onOpen
    })
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(element(rows))
  })
  const row = (title: string) =>
    tree!.root
      .findAllByType('MobileHomeBotListRow' as never)
      .find((each) => each.props.row.title === title)!.props
  return {
    row,
    sheets: () => tree!.root.findAllByType('ActionSheetModal' as never),
    sheet: () => tree!.root.findByType('ActionSheetModal' as never).props,
    rerender: (shown: readonly HomeBotRow[], listed = shown, narrowed = false) =>
      act(() => tree!.update(element(shown, listed, narrowed)))
  }
}

describe("Bots tab's bot menu", () => {
  it('closes, opening nothing, once the bot goes', () => {
    const onOpen = vi.fn()
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const list = renderList([scout, pilot], onOpen)
    act(() => list.row('Pilot').onLongPress(pilot))
    const press = list.sheet().actions[0].onPress
    list.rerender([scout])
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('closes, opening nothing, once its computer drops', () => {
    const onOpen = vi.fn()
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const list = renderList([scout, pilot], onOpen)
    act(() => list.row('Pilot').onLongPress(pilot))
    const press = list.sheet().actions[0].onPress
    list.rerender([scout, bot('b', 'Pilot', { offline: true })])
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('stays where it is through a search that finds none, never coming back by itself', () => {
    const scout = bot('a', 'Scout')
    const list = renderList([scout])
    list.rerender([scout], [scout], true)
    act(() => list.row('Scout').onLongPress(scout))
    // The search finds none; the bot is still listed.
    list.rerender([], [scout], true)
    expect(list.sheets()).toHaveLength(1)
    expect(list.sheet().visible).toBe(true)
    act(() => list.sheet().onClose())
    list.rerender([scout])
    expect(list.sheet().visible).toBe(false)
  })
})
