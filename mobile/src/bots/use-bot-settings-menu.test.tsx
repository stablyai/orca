import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { BotSettingsMenuTarget } from './use-bot-settings-menu'

// Only the menu's own part is under test: the sheet it hands ActionSheetModal.
vi.mock('lucide-react-native', () => ({ Settings: 'Settings' }))
vi.mock('../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

const { useBotSettingsMenu } = await import('./use-bot-settings-menu')

type Bot = { key: string; name: string; open: () => void }

/** A list of `bots` with one menu, as each list holds it; a long press shows it for a key. */
function renderList(bots: readonly Bot[]) {
  let show: ((key: string) => void) | undefined
  function List(props: { bots: readonly Bot[] }) {
    const menu = useBotSettingsMenu((key: string): BotSettingsMenuTarget | undefined => {
      const bot = props.bots.find((each) => each.key === key)
      return bot && { title: bot.name, open: bot.open }
    })
    show = menu.show
    return menu.sheet as never
  }
  let tree: ReactTestRenderer | undefined
  act(() => {
    tree = create(createElement(List, { bots }))
  })
  const sheet = () => tree!.root.findByType('ActionSheetModal' as never).props
  return {
    sheet,
    longPress: (key: string) => act(() => show!(key)),
    rerender: (next: readonly Bot[]) => act(() => tree!.update(createElement(List, { bots: next })))
  }
}

const bot = (key: string, name: string): Bot => ({ key, name, open: vi.fn() })

describe('a bot row long press menu', () => {
  it("shows the bot's name over one Settings row, which opens that bot's settings", () => {
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const list = renderList([scout, pilot])
    expect(list.sheet().visible).toBe(false)
    list.longPress('b')
    expect(list.sheet().visible).toBe(true)
    expect(list.sheet().title).toBe('Pilot')
    const actions = list.sheet().actions
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({ label: 'Settings', icon: 'Settings' })
    // Settings open on another screen once the sheet's native modal is gone, as other menus do.
    expect(actions[0].closeBeforePress).toBe(true)
    act(() => {
      actions[0].onPress()
      list.sheet().onClose()
    })
    expect(pilot.open).toHaveBeenCalledTimes(1)
    expect(scout.open).not.toHaveBeenCalled()
    expect(list.sheet().visible).toBe(false)
  })

  it('closes, opening nothing, once the bot goes while it shows', () => {
    const scout = bot('a', 'Scout')
    const pilot = bot('b', 'Pilot')
    const list = renderList([scout, pilot])
    list.longPress('b')
    const press = list.sheet().actions[0].onPress
    // Another bot takes its place in the list.
    list.rerender([scout, bot('c', 'Pilot')])
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    expect(pilot.open).not.toHaveBeenCalled()
    expect(scout.open).not.toHaveBeenCalled()
    // Coming back doesn't reopen a menu that closed.
    list.rerender([scout, pilot])
    expect(list.sheet().visible).toBe(false)
  })

  it('opens nothing when the bot goes while the sheet slides away', () => {
    const pilot = bot('b', 'Pilot')
    const list = renderList([pilot])
    list.longPress('b')
    const press = list.sheet().actions[0].onPress
    act(() => list.sheet().onClose())
    list.rerender([])
    // The sheet runs the picked row once it has closed.
    act(() => press())
    expect(pilot.open).not.toHaveBeenCalled()
  })

  it('opens the bot as it is now, not as it was when pressed', () => {
    const before = bot('b', 'Pilot')
    const after = bot('b', 'Pilot')
    const list = renderList([before])
    list.longPress('b')
    list.rerender([after])
    act(() => list.sheet().actions[0].onPress())
    expect(after.open).toHaveBeenCalledTimes(1)
    expect(before.open).not.toHaveBeenCalled()
  })
})
