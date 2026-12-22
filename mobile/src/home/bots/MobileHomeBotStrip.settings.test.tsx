import { createElement, type ReactNode } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/bot-items-page-host'
import type { HomeBotRow } from './home-bot-row-views'

// Only the strip's own wiring is under test: what each face hands its press.
const haptic = vi.fn()
vi.mock('react-native', () => ({
  FlatList: (props: {
    data: readonly unknown[]
    renderItem: (info: { item: unknown; index: number }) => ReactNode
  }) => props.data.map((item, index) => props.renderItem({ item, index })),
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View'
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../theme/mobile-theme', () => ({ radii: {}, spacing: {} }))
vi.mock('../../theme/themed-styles', () => ({
  useThemedStyles: () => ({}),
  themedStyleSheet: () => ({})
}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => haptic() }))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColors: () => ({}) }))
vi.mock('../../agents/presentation/agent-spinner-visibility', () => ({
  AgentRowVisibilityContext: ({ children }: { children: ReactNode }) => children,
  useAgentListViewability: () => ({ store: null, listProps: {} })
}))
vi.mock('../../bots/host-bot-row-facts', () => ({ mobileBotAvatarSource: () => ({}) }))
vi.mock('../../bots/BotFace', () => ({ BotFace: 'BotFace' }))
vi.mock('../../bots/MobileBotAvatar', () => ({ MobileBotAvatar: 'MobileBotAvatar' }))
vi.mock('../../bots/MobileBotFaceStack', () => ({ MobileBotFaceStack: 'MobileBotFaceStack' }))
vi.mock('../../components/text/MiddleEllipsisText', () => ({
  MiddleEllipsisText: 'MiddleEllipsisText'
}))
vi.mock('./MobileHomeBotFace', () => ({ botFaceState: () => 'idle' }))

const { MobileHomeBotStrip } = await import('./MobileHomeBotStrip')

const bot = (fields: object = {}) =>
  ({ kind: 'bot', key: 'b1', title: 'IT', takesSettings: true, ...fields }) as unknown as HomeBotRow

const asking = new Set<string>()
const strip = (row: HomeBotRow, onOpen = vi.fn(), onLongPress = vi.fn()) =>
  createElement(MobileHomeBotStrip, {
    rows: [row],
    onOpen,
    onLongPress,
    placeholders: 0,
    placeholdersHidden: false,
    askingBotIds: asking
  })

function face(row: HomeBotRow, onOpen = vi.fn(), onLongPress = vi.fn()) {
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(strip(row, onOpen, onLongPress))
  })
  return tree!.root.findByType('Pressable' as never).props
}

describe("Feed strip's bot long press", () => {
  it("shows Feed's settings menu for the bot, with the Bots list's press and buzz", () => {
    const onOpen = vi.fn()
    const onLongPress = vi.fn()
    const row = bot()
    haptic.mockClear()
    const pressable = face(row, onOpen, onLongPress)
    expect(pressable.delayLongPress).toBe(400)
    act(() => pressable.onLongPress())
    expect(onLongPress).toHaveBeenCalledWith(row)
    expect(haptic).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('still opens the bot on a short press', () => {
    const onOpen = vi.fn()
    const row = bot()
    const pressable = face(row, onOpen)
    act(() => pressable.onPress())
    expect(onOpen).toHaveBeenCalledWith(row)
    expect(onOpen).not.toHaveBeenCalledWith(row, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it('offers the settings as a screen reader action too', () => {
    const onOpen = vi.fn()
    const row = bot()
    const pressable = face(row, onOpen)
    expect(pressable.accessibilityActions).toEqual([{ name: 'settings', label: 'IT, Settings' }])
    act(() => pressable.onAccessibilityAction({ nativeEvent: { actionName: 'settings' } }))
    expect(onOpen).toHaveBeenCalledWith(row, BOT_SETTINGS_OPEN_PANE_KEY)
  })

  it.each([{ offline: true }, { kind: 'shared' }, { kind: 'group' }, { takesSettings: undefined }])(
    'offers no menu or action for %o',
    (fields) => {
      const pressable = face(bot(fields))
      expect(pressable.onLongPress).toBeUndefined()
      expect(pressable.accessibilityActions).toBeUndefined()
    }
  )

  it('follows a computer that starts or stops opening settings, on a face it otherwise keeps', () => {
    let tree: ReturnType<typeof create> | undefined
    act(() => {
      tree = create(strip(bot({ takesSettings: undefined })))
    })
    const pressable = () => tree!.root.findByType('Pressable' as never).props
    expect(pressable().onLongPress).toBeUndefined()
    act(() => tree!.update(strip(bot())))
    expect(pressable().onLongPress).toBeDefined()
    act(() => tree!.update(strip(bot({ takesSettings: undefined }))))
    expect(pressable().onLongPress).toBeUndefined()
  })
})
