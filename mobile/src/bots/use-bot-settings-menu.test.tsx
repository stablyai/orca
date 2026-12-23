import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { BotSettingsMenuTarget } from './use-bot-settings-menu'

// Only the menu's own part is under test: the sheet it hands ActionSheetModal.
// Its screen blurs as another screen comes over it; the test blurs it by hand.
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
vi.mock('./use-open-bot-home', () => ({ useOpenBotHome: () => () => {} }))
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

/** Picks a sheet row as ActionSheetModal does: a closeBeforePress row closes the sheet and runs
 *  once it has slid away, which `slidAway` stands for. */
function pick(sheet: ReturnType<typeof renderList>['sheet']) {
  const action: { closeBeforePress?: boolean; onPress: () => void } = sheet().actions[0]
  let pending: (() => void) | null = null
  act(() => {
    if (action.closeBeforePress) {
      pending = action.onPress
      sheet().onClose()
    } else {
      action.onPress()
    }
  })
  return {
    slidAway: () =>
      act(() => {
        const run = pending
        pending = null
        run?.()
      })
  }
}

const blur = () => act(() => blurs.splice(0).forEach((each) => each()))

describe('a bot row long press menu', () => {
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

  it("shows the bot's name as it is now, and keeps the last one as the sheet slides away", () => {
    const list = renderList([bot('a', 'Scout')])
    list.longPress('a')
    list.rerender([bot('a', 'Renamed')])
    expect(list.sheet().title).toBe('Renamed')
    act(() => list.sheet().onClose())
    expect(list.sheet().visible).toBe(false)
    expect(list.sheet().title).toBe('Renamed')
  })
})

describe('a bot row long press menu and its screen', () => {
  it('closes once its screen is covered, and a Settings picked as it slid away opens nothing', () => {
    const pilot = bot('b', 'Pilot')
    const list = renderList([pilot])
    list.longPress('b')
    const picked = pick(list.sheet)
    // A notification opens another screen over this one while the sheet slides away.
    blur()
    expect(list.sheet().visible).toBe(false)
    picked.slidAway()
    expect(pilot.open).not.toHaveBeenCalled()
  })

  it('closes when its screen is covered while it shows', () => {
    const pilot = bot('b', 'Pilot')
    const list = renderList([pilot])
    list.longPress('b')
    expect(list.sheet().visible).toBe(true)
    blur()
    expect(list.sheet().visible).toBe(false)
  })
})
