import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'

// Only the row's own wiring is under test: what it hands MobileBotRowView as onSettings.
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

function rowSettings(
  settings: boolean | undefined,
  onOpen: (row: HomeBotRow, pane?: string) => void,
  row: HomeBotRow = bot
) {
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(createElement(MobileHomeBotRows, { rows: [row], settings, onOpen }))
  })
  return tree!.root.findByType('MobileBotRowView' as never).props.onSettings as
    | (() => void)
    | undefined
}

describe('MobileHomeBotRows settings button', () => {
  it('gives each reachable bot row a settings button that opens its settings pane', () => {
    const onOpen = vi.fn()
    const onSettings = rowSettings(undefined, onOpen)
    expect(onSettings).toBeTypeOf('function')
    onSettings?.()
    expect(onOpen).toHaveBeenCalledWith(bot, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it('draws no settings button when the list passes settings={false}', () => {
    expect(rowSettings(false, vi.fn())).toBeUndefined()
  })

  it("draws no settings button while the bot's computer can't open settings for phones", () => {
    // Feed's search results draw these rows too.
    const older = { ...bot, takesSettings: undefined } as HomeBotRow
    expect(rowSettings(undefined, vi.fn(), older)).toBeUndefined()
  })
})
