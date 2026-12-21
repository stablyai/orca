import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'

// Only the row's own wiring is under test: what it hands MobileBotRowView as onSettings.
vi.mock('react-native', () => ({ View: 'View', useWindowDimensions: () => ({ fontScale: 1 }) }))
vi.mock('../../theme/mobile-theme', () => ({ spacing: { sm: 8, md: 12 } }))
vi.mock('../../theme/themed-styles', () => ({ useThemedStyles: () => ({}) }))
vi.mock('../home-list-styles', () => ({ homeListStylesSheet: {} }))
vi.mock('./MobileHomeBotFolderRow', () => ({ MobileHomeBotFolderRow: 'MobileHomeBotFolderRow' }))
vi.mock('lucide-react-native', () => ({ Users: 'Users' }))
vi.mock('../../bots/host-bots-read', () => ({ botHomeWorktreeId: () => 'home-wt' }))
vi.mock('../../bots/mobile-bot-row-line', () => ({
  mobileBotRowLimitAndPane: () => ({ limitText: null, previewPaneKey: undefined })
}))
vi.mock('../../bots/use-mobile-bot-usage-limit-stop', () => ({
  useMobileBotUsageLimitStop: () => null
}))
vi.mock('../../hooks/use-now', () => ({ useSharedNowSnapshot: () => 0 }))
vi.mock('../../bots/host-bot-row-facts', () => ({ mobileBotAvatarSource: () => null }))
vi.mock('../../bots/MobileBotFaceStack', () => ({ MobileBotFaceStack: 'MobileBotFaceStack' }))
vi.mock('../../bots/MobileBotHomeRow', () => ({ MobileBotRowView: 'MobileBotRowView' }))
vi.mock('../../bots/MobileBotRowBadges', () => ({
  MobileBotNeedsYouCount: 'MobileBotNeedsYouCount',
  MobileBotRowAvatar: 'MobileBotRowAvatar',
  MobileBotRowStatus: 'MobileBotRowStatus'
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
  pairedHostId: 'host-1'
} as unknown as HomeBotRow

function rowSettings(
  settings: boolean | undefined,
  onOpen: (row: HomeBotRow, pane?: string) => void
) {
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(createElement(MobileHomeBotRows, { rows: [bot], settings, onOpen }))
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
})
