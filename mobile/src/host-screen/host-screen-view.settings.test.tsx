import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { HostScreenController } from './use-host-screen-controller'

// The screen's own part: its list skips renders while hidden, yet sees the render that hides it.
// The list stands in, holding the real bot menu as the computer screen's list does.
const opened = vi.fn()
let show: ((bot: string) => void) | undefined
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: () => {} },
  View: 'View'
}))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }))
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('../bots/use-open-bot-home', () => ({ useOpenBotHome: () => () => {} }))
vi.mock('lucide-react-native', () => ({ CircleAlert: 'CircleAlert', Settings: 'Settings' }))
vi.mock('../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('../components/feedback/MobileStateView', () => ({ MobileStateView: 'MobileStateView' }))
vi.mock('../components/feedback/TransientToast', () => ({ TransientToast: 'TransientToast' }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../theme/themed-styles', () => ({ useThemedStyles: () => ({}) }))
vi.mock('./host-screen-styles', () => ({ hostScreenStylesSheet: {} }))
vi.mock('./host-screen-header', () => ({ HostScreenHeader: 'HostScreenHeader' }))
vi.mock('./host-bottom-bar', () => ({ HostBottomBar: 'HostBottomBar' }))
vi.mock('./host-screen-overlays', () => ({ HostScreenOverlays: 'HostScreenOverlays' }))
vi.mock('../bots/use-mobile-bot-group-editor', () => ({
  useMobileBotGroupEditor: () => ({ sheets: null })
}))
vi.mock('./workspace-list/host-workspace-list', async () => {
  const { useBotSettingsMenu } = await import('../bots/use-bot-settings-menu')
  return {
    HostWorkspaceList: ({ controller }: { controller: HostScreenController }) => {
      const menu = useBotSettingsMenu((bot: string) =>
        controller.hidden ? undefined : { title: bot, open: () => opened(bot) }
      )
      show = menu.show
      return menu.sheet
    }
  }
})

const { HostScreenView } = await import('./host-screen-view')

const controller = (hidden: boolean) =>
  ({
    hidden,
    state: {
      error: null,
      showWorkspaceOptions: false,
      actionTarget: null,
      showNewWorktree: false,
      actionError: '',
      serverNotice: null,
      setActionError: vi.fn(),
      setServerNotice: vi.fn()
    },
    routeNotice: null,
    noticeParam: null,
    setDismissedNotice: vi.fn(),
    actions: { leaveHost: vi.fn() }
  }) as unknown as HostScreenController

describe("computer screen's bot menu as the screen hides", () => {
  it('closes, opening nothing, and stays closed once the screen shows again', () => {
    let tree: ReactTestRenderer | undefined
    act(() => {
      tree = create(createElement(HostScreenView, { controller: controller(false) }))
    })
    const sheet = () => tree!.root.findByType('ActionSheetModal' as never).props
    act(() => show!('Scout'))
    expect(sheet().visible).toBe(true)
    const press = sheet().actions[0].onPress
    act(() => tree!.update(createElement(HostScreenView, { controller: controller(true) })))
    expect(sheet().visible).toBe(false)
    act(() => press())
    expect(opened).not.toHaveBeenCalled()
    act(() => tree!.update(createElement(HostScreenView, { controller: controller(false) })))
    expect(sheet().visible).toBe(false)
  })
})
