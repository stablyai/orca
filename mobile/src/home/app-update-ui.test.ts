// Regression tests for the v4 Home update toast (copy, swipe-vs-tap suppression, screen-reader
// dismiss, TransientToast priority) and Settings > About versionless copy.
import { createElement } from 'react'
import { act, create, type ReactTestInstance } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

type PanHandlers = {
  start?: () => void
  update?: (event: { translationX: number }) => void
  end?: (event: { translationX: number; velocityX: number }) => void
  finalize?: () => void
}

type MockAppUpdateState = {
  lastCheckedAt: number | null
  available: { version: string; versionCode?: number; url: string } | null
  dismissedVersion: string | null
  checking: boolean
}

type MockState = {
  appUpdateState: MockAppUpdateState
  dismiss: ReturnType<typeof vi.fn>
  openAppUpdate: ReturnType<typeof vi.fn<() => Promise<boolean>>>
  alert: ReturnType<typeof vi.fn>
  timingEnds: ((finished: boolean) => void)[]
  lastPan: PanHandlers | null
}

const mockState = vi.hoisted<MockState>(() => ({
  appUpdateState: {
    lastCheckedAt: 1000,
    available: {
      version: '',
      versionCode: 52,
      url: 'https://play.google.com/store/apps/details?id=dev.orca.app'
    },
    dismissedVersion: null,
    checking: false
  },
  dismiss: vi.fn(),
  openAppUpdate: vi.fn(async () => true),
  alert: vi.fn(),
  timingEnds: [],
  lastPan: null
}))

vi.mock('react-native', () => ({
  Alert: { alert: mockState.alert },
  Platform: { OS: 'ios', select: (choices: { ios?: unknown }) => choices.ios },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))

vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react')
  return {
    default: { View: 'AnimatedView' },
    ReduceMotion: { Never: 'never' },
    cancelAnimation: () => {},
    runOnJS: (fn: unknown) => fn,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: (initial: unknown) => useRef({ value: initial }).current,
    withTiming: (to: number, _config: unknown, callback?: (finished: boolean) => void) => {
      if (callback) {
        mockState.timingEnds.push(callback)
      }
      return to
    }
  }
})

vi.mock('react-native-gesture-handler', () => ({
  Gesture: {
    Pan: () => {
      const gesture: Record<string, unknown> & PanHandlers = {}
      Object.assign(gesture, {
        activeOffsetX: () => gesture,
        failOffsetY: () => gesture,
        onStart: (start: PanHandlers['start']) => Object.assign(gesture, { start }),
        onUpdate: (update: PanHandlers['update']) => Object.assign(gesture, { update }),
        onEnd: (end: PanHandlers['end']) => Object.assign(gesture, { end }),
        onFinalize: (finalize: PanHandlers['finalize']) => Object.assign(gesture, { finalize })
      })
      mockState.lastPan = gesture
      return gesture
    }
  },
  GestureDetector: 'GestureDetector'
}))

vi.mock('lucide-react-native', () => ({
  ArrowUpFromLine: 'ArrowUpFromLine',
  ArrowUpRight: 'ArrowUpRight'
}))

vi.mock('../components/motion/css-transition', () => ({ MotionView: 'MotionView' }))
vi.mock('../components/motion/page-motion', () => ({
  useMotionState: () => ({ ref: () => {}, style: {} })
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, params?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => params?.[name] ?? '')
}))
vi.mock('../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => false }))
vi.mock('../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({
    accentBlue: '#3b82f6',
    sheetGroup: '#ffffff',
    textPrimary: '#111111',
    textMuted: '#666666',
    translucentFill: 'rgba(0,0,0,0.06)'
  }),
  useMobileColorScheme: () => 'light'
}))
vi.mock('../theme/themed-styles', () => ({
  themedStyleSheet: (
    factory: (colors: Record<string, string>, scheme: 'light' | 'dark') => unknown
  ) => factory,
  useThemedStyles: (sheet: (colors: Record<string, string>, scheme: 'light' | 'dark') => unknown) =>
    sheet(
      {
        accentBlue: '#3b82f6',
        sheetGroup: '#ffffff',
        textPrimary: '#111111',
        textMuted: '#666666',
        translucentFill: 'rgba(0,0,0,0.06)'
      },
      'light'
    )
}))
vi.mock('../components/list/ListGroup', () => ({ ListRow: 'ListRow' }))
vi.mock('../settings/settings-screen-frame', () => ({ SettingsSection: 'SettingsSection' }))
vi.mock('../app-update/app-update-runtime', () => ({
  appUpdateChecker: { dismiss: mockState.dismiss },
  isRetiredGithubAndroidApp: false,
  openAppUpdate: mockState.openAppUpdate,
  useAppUpdateState: () => mockState.appUpdateState
}))

import { AppUpdateCard } from './AppUpdateCard'
import { MobileHomeAppUpdateCard } from './MobileHomeAppUpdateCard'
import { AppUpdateSettingsRows } from '../settings/app-update-settings-rows'

function textOf(node: ReactTestInstance): string[] {
  return node.findAll((el) => String(el.type) === 'Text').map((el) => String(el.props.children))
}

afterEach(() => {
  mockState.dismiss.mockReset()
  mockState.openAppUpdate.mockReset()
  mockState.openAppUpdate.mockResolvedValue(true)
  mockState.alert.mockReset()
  mockState.timingEnds.length = 0
  mockState.appUpdateState = {
    lastCheckedAt: 1000,
    available: {
      version: '',
      versionCode: 52,
      url: 'https://play.google.com/store/apps/details?id=dev.orca.app'
    },
    dismissedVersion: null,
    checking: false
  }
})

describe('AppUpdateCard', () => {
  it('renders Update available + Update in textPrimary without x button, and suppresses tap after swipe', () => {
    const onPress = vi.fn()
    const onDismiss = vi.fn()
    const onHeightChange = vi.fn()

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(AppUpdateCard, { onPress, onDismiss, onHeightChange }))
    })

    expect(textOf(tree.root)).toEqual(['Update available', 'Update'])
    const titleNode = tree.root.findAll((el) => String(el.type) === 'Text')[0]
    expect(titleNode.props.numberOfLines).toBe(2)
    const buttonTextNode = tree.root.findAll((el) => String(el.type) === 'Text')[1]
    expect(buttonTextNode.props.style.color).toBe('#111111')

    const outer = tree.root.findAll((el) => typeof el.props.onLayout === 'function')[0]
    act(() => {
      outer.props.onLayout({ nativeEvent: { layout: { width: 358, height: 58 } } })
    })
    expect(onHeightChange).toHaveBeenCalledWith(58)

    const pressable = tree.root.findAll((el) => String(el.type) === 'Pressable')[0]
    act(() => {
      pressable.props.onPress()
    })
    expect(onPress).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()

    // Sideways swipe past 25% dismisses and prevents a synthetic tap right after finalize.
    const pan = mockState.lastPan
    expect(pan).not.toBeNull()
    act(() => {
      pan?.start?.()
      pan?.update?.({ translationX: 140 })
      pan?.end?.({ translationX: 140, velocityX: 400 })
      pan?.finalize?.()
      pressable.props.onPress()
      for (const finish of mockState.timingEnds.splice(0)) {
        finish(true)
      }
    })
    expect(onPress).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)

    // Screen-reader dismiss works via both escape and dismiss action.
    act(() => {
      outer.props.onAccessibilityEscape()
      pressable.props.onAccessibilityAction({ nativeEvent: { actionName: 'dismiss' } })
    })
    expect(onDismiss).toHaveBeenCalledTimes(3)
    act(() => tree.unmount())
  })
})

describe('MobileHomeAppUpdateCard TransientToast coexistence', () => {
  it('hides while a transient toast is showing without resetting list padding, then restores', () => {
    const onHeightChange = vi.fn()
    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(MobileHomeAppUpdateCard, { hidden: false, onHeightChange }))
    })
    expect(textOf(tree.root)).toEqual(['Update available', 'Update'])

    act(() => {
      tree.update(createElement(MobileHomeAppUpdateCard, { hidden: true, onHeightChange }))
    })
    expect(tree.toJSON()).toBeNull()
    expect(onHeightChange).not.toHaveBeenCalledWith(0)

    act(() => {
      tree.update(createElement(MobileHomeAppUpdateCard, { hidden: false, onHeightChange }))
    })
    expect(textOf(tree.root)).toEqual(['Update available', 'Update'])

    // Once dismissed/unavailable, height resets to 0 so list end padding settles.
    mockState.appUpdateState = { ...mockState.appUpdateState, dismissedVersion: '52' }
    act(() => {
      tree.update(createElement(MobileHomeAppUpdateCard, { hidden: false, onHeightChange }))
    })
    expect(tree.toJSON()).toBeNull()
    expect(onHeightChange).toHaveBeenCalledWith(0)
    act(() => tree.unmount())
  })
})

describe('AppUpdateSettingsRows', () => {
  it('renders Update when version is empty (Play Core), Update to Orca <v> when known, and none when null', () => {
    const renderRows = (available: string | null) => {
      let tree!: ReturnType<typeof create>
      act(() => {
        tree = create(
          createElement(AppUpdateSettingsRows, {
            available,
            lastCheckedAt: 1000,
            now: 2000,
            checkStatus: 'idle',
            onUpdate: () => {},
            onCheck: () => {}
          })
        )
      })
      const titles = tree.root
        .findAll((el) => String(el.type) === 'ListRow')
        .map((el) => el.props.title)
      act(() => tree.unmount())
      return titles
    }

    expect(renderRows('')).toEqual(['Update', 'Check for updates'])
    expect(renderRows('1.4.330')).toEqual(['Update to Orca 1.4.330', 'Check for updates'])
    expect(renderRows(null)).toEqual(['Check for updates'])
  })
})
