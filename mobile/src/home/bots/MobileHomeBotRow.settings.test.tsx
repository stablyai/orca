import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'

// Only the row's own wiring is under test: what it hands MobileBotRowView for a long press and
// for the screen reader's settings action.
const haptic = vi.fn()
vi.mock('lucide-react-native', () => ({ Users: 'Users' }))
vi.mock('../../bots/host-bots-read', () => ({ botHomeWorktreeId: () => 'home-wt' }))
vi.mock('../../bots/mobile-bot-row-line', () => ({
  mobileBotRowLimitAndPane: () => ({ limitText: null, previewPaneKey: undefined })
}))
vi.mock('../../bots/use-mobile-bot-usage-limit-stop', () => ({
  useMobileBotUsageLimitStop: () => null
}))
vi.mock('../../hooks/use-now', () => ({ useSharedNowSnapshot: () => 0 }))
vi.mock('../../bots/MobileBotRowView', () => ({ MobileBotRowView: 'MobileBotRowView' }))
vi.mock('./MobileHomeBotFace', () => ({
  botFaceState: () => 'idle',
  MobileHomeBotFace: 'MobileHomeBotFace'
}))
vi.mock('../../i18n/ui-intl-locale', () => ({ intlLocaleFor: () => 'en' }))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback,
  useMobileUiLocale: () => 'en'
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({ sheetGroup: '#000', textSecondary: '#888' })
}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => haptic() }))

const { MobileHomeBotRows } = await import('./MobileHomeBotRow')

const bot = {
  kind: 'bot',
  key: 'b1',
  title: 'IT',
  bot: { paused: false, chatSessionId: 'chat-1' },
  dot: null,
  line: null,
  asking: false,
  needsYou: 0,
  unread: false,
  executionHost: 'local',
  pairedHostId: 'host-1',
  takesSettings: true
} as unknown as HomeBotRow

function rowView(
  settings: boolean | undefined,
  onOpen: (row: HomeBotRow, pane?: string) => void,
  row: HomeBotRow = bot,
  onLongPress: ((row: HomeBotRow) => void) | null = vi.fn()
) {
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(
      createElement(MobileHomeBotRows, {
        rows: [row],
        settings,
        onOpen,
        onLongPress: onLongPress ?? undefined
      })
    )
  })
  return tree!.root.findByType('MobileBotRowView' as never).props as {
    onPress: () => void
    onLongPress?: () => void
    onSettings?: () => void
  }
}

describe('MobileHomeBotRows long press', () => {
  it("shows the list's settings menu for each reachable bot row, and keeps its settings action", () => {
    const onOpen = vi.fn()
    const onLongPress = vi.fn()
    haptic.mockClear()
    const view = rowView(undefined, onOpen, bot, onLongPress)
    expect(view.onLongPress).toBeTypeOf('function')
    view.onLongPress?.()
    expect(onLongPress).toHaveBeenCalledWith(bot)
    expect(haptic).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    // The screen reader's settings action opens its settings pane.
    view.onSettings?.()
    expect(onOpen).toHaveBeenCalledWith(bot, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it('still opens the chat on a short press', () => {
    const onOpen = vi.fn()
    rowView(undefined, onOpen).onPress()
    expect(onOpen).toHaveBeenCalledWith(bot, undefined)
  })

  it('offers no menu or settings action when the list passes settings={false}', () => {
    const view = rowView(false, vi.fn())
    expect(view.onLongPress).toBeUndefined()
    expect(view.onSettings).toBeUndefined()
  })

  it('offers no menu where the list hands no long press', () => {
    expect(rowView(undefined, vi.fn(), bot, null).onLongPress).toBeUndefined()
  })

  it("offers no menu or settings action while the bot's computer can't open settings for phones", () => {
    // Feed's search results draw these rows too.
    const older = { ...bot, takesSettings: undefined } as HomeBotRow
    const view = rowView(undefined, vi.fn(), older)
    expect(view.onLongPress).toBeUndefined()
    expect(view.onSettings).toBeUndefined()
  })

  it.each([{ offline: true }, { kind: 'shared' }, { kind: 'group' }])(
    'offers no menu for %o',
    (fields) => {
      const view = rowView(undefined, vi.fn(), { ...bot, ...fields } as HomeBotRow)
      expect(view.onLongPress).toBeUndefined()
      expect(view.onSettings).toBeUndefined()
    }
  )
})
