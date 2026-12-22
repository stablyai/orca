import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-rows'

const haptic = vi.fn()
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
vi.mock('../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => haptic() }))
vi.mock('./MobileHomeBotFace', () => ({ MobileHomeBotFace: 'MobileHomeBotFace' }))
vi.mock('../../bots/BotFace', () => ({ BOT_LANE: 42 }))
vi.mock('./MobileHomeBotRow', () => ({
  useHomeBotRowLimit: () => ({ limitText: null, previewPaneKey: undefined })
}))
vi.mock('../list-style/LineageRail', () => ({ LineageRail: 'LineageRail' }))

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

function render(row: HomeBotRow, onOpen = vi.fn(), onLongPress = vi.fn()) {
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(createElement(MobileHomeBotListRow, { row, state: 'idle', onOpen, onLongPress }))
  })
  return tree!.root.findByType('Pressable' as never).props
}

describe('Bots tab row long press', () => {
  it("shows the list's settings menu for the bot, pressed and buzzed as the group rows", () => {
    const onOpen = vi.fn()
    const onLongPress = vi.fn()
    const row = bot()
    haptic.mockClear()
    const pressable = render(row, onOpen, onLongPress)
    expect(pressable.delayLongPress).toBe(400)
    act(() => pressable.onLongPress())
    expect(onLongPress).toHaveBeenCalledWith(row)
    expect(haptic).toHaveBeenCalledTimes(1)
    // The menu opens the settings; the long press itself opens nothing.
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('still opens the chat on a short press', () => {
    const onOpen = vi.fn()
    const row = bot()
    const pressable = render(row, onOpen)
    act(() => pressable.onPress())
    expect(onOpen).toHaveBeenCalledWith(row, undefined)
  })

  it('keeps the screen reader action that opens the bot settings', () => {
    const onOpen = vi.fn()
    const row = bot()
    const pressable = render(row, onOpen)
    expect(pressable.accessibilityActions).toEqual([{ name: 'settings', label: 'IT, Settings' }])
    act(() => pressable.onAccessibilityAction({ nativeEvent: { actionName: 'settings' } }))
    expect(onOpen).toHaveBeenLastCalledWith(row, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it.each([{ offline: true }, { kind: 'shared' }, { kind: 'group' }])(
    'offers no menu for %o',
    (fields) => {
      const pressable = render(bot(fields))
      expect(pressable.onLongPress).toBeUndefined()
      expect(pressable.accessibilityActions).toBeUndefined()
    }
  )

  it("offers no menu or screen reader action while its computer can't open settings", () => {
    // An older computer, or one not read live yet.
    const pressable = render(bot({ takesSettings: undefined }))
    expect(pressable.onLongPress).toBeUndefined()
    expect(pressable.accessibilityActions).toBeUndefined()
  })
})
