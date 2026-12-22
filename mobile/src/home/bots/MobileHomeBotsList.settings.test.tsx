import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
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

function renderList(rows: readonly HomeBotRow[], onOpen = vi.fn()) {
  const element = (shown: readonly HomeBotRow[]) =>
    createElement(MobileHomeBotsList, {
      rows: shown,
      listedRows: shown,
      folders: [],
      query: '',
      narrowed: false,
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
    rerender: (next: readonly HomeBotRow[]) => act(() => tree!.update(element(next)))
  }
}

describe("Bots tab's bot menu", () => {
  it("shows one menu for the list, with the long-pressed bot's name, whose Settings open it", () => {
    const onOpen = vi.fn()
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const list = renderList([scout, pilot], onOpen)
    expect(list.sheets()).toHaveLength(1)
    expect(list.sheet().visible).toBe(false)
    // Every row hands its long press to the same menu.
    expect(list.row('Scout').onLongPress).toBe(list.row('Pilot').onLongPress)
    act(() => list.row('Pilot').onLongPress(pilot))
    expect(list.sheet().visible).toBe(true)
    expect(list.sheet().title).toBe('Pilot')
    expect(list.sheet().actions[0].label).toBe('Settings')
    act(() => list.sheet().actions[0].onPress())
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith(pilot, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it('closes, opening nothing, once the bot goes or its computer drops', () => {
    const onOpen = vi.fn()
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const list = renderList([scout, pilot], onOpen)
    act(() => list.row('Pilot').onLongPress(pilot))
    const press = list.sheet().actions[0].onPress
    list.rerender([scout, bot('b', 'Pilot', { offline: true })])
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    list.rerender([scout])
    act(() => press())
    expect(onOpen).not.toHaveBeenCalled()
  })
})
