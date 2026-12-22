import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'

vi.mock('react-native', () => ({ Pressable: 'Pressable', Text: 'Text', View: 'View' }))
vi.mock('lucide-react-native', () => ({ Users: 'Users' }))
vi.mock('../../components/markdown/parsing/markdown-preview-line', () => ({
  markdownPreviewLine: (text: string) => text
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../theme/mobile-theme', () => ({ spacing: { lg: 16, md: 12 }, type: {} }))
vi.mock('../../theme/themed-styles', () => ({
  useThemedStyles: () => ({}),
  themedStyleSheet: () => ({})
}))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('./MobileHomeBotFace', () => ({ MobileHomeBotFace: 'MobileHomeBotFace' }))
vi.mock('../../bots/BotFace', () => ({ BOT_LANE: 42 }))
vi.mock('./MobileHomeBotRow', () => ({
  useHomeBotRowLimit: () => ({ limitText: null, previewPaneKey: undefined })
}))
vi.mock('../list-style/LineageRail', () => ({ LineageRail: 'LineageRail' }))
vi.mock('../../bots/MobileBotRowSettingsButton', () => ({
  MobileBotRowSettingsButton: 'MobileBotRowSettingsButton'
}))

const { MobileHomeBotListRow } = await import('./MobileHomeBotListRow')

const bot = (fields: object = {}) =>
  ({
    kind: 'bot',
    key: 'b1',
    title: 'IT',
    preview: 'Done',
    age: '2m',
    takesSettings: true,
    ...fields
  }) as unknown as HomeBotRow

function render(row: HomeBotRow, onOpen = vi.fn()) {
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(createElement(MobileHomeBotListRow, { row, state: 'idle', onOpen }))
  })
  return tree!.root
}

describe('Bots tab row settings button', () => {
  it('opens the bot settings from the button and from the screen reader action', () => {
    const onOpen = vi.fn()
    const row = bot()
    const root = render(row, onOpen)
    const button = root.findByType('MobileBotRowSettingsButton' as never)
    expect(button.props.label).toBe('IT, Settings')
    act(() => button.props.onPress())
    expect(onOpen).toHaveBeenLastCalledWith(row, BOT_SETTINGS_OPEN_PANE_KEY)
    const pressable = root.findByType('Pressable' as never)
    expect(pressable.props.accessibilityActions).toEqual([
      { name: 'settings', label: 'IT, Settings' }
    ])
  })

  it.each([{ offline: true }, { kind: 'shared' }, { kind: 'group' }])(
    'draws none for %o',
    (fields) => {
      const root = render(bot(fields))
      expect(root.findAllByType('MobileBotRowSettingsButton' as never)).toHaveLength(0)
    }
  )

  it("draws no button or screen reader action while its computer can't open settings", () => {
    // An older computer, or one not read live yet.
    const root = render(bot({ takesSettings: undefined }))
    expect(root.findAllByType('MobileBotRowSettingsButton' as never)).toHaveLength(0)
    expect(root.findByType('Pressable' as never).props.accessibilityActions).toBeUndefined()
  })
})
