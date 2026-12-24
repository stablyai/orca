import { createElement, useEffect } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SectionHeader } from '../../components/list/ListGroup'
import { NavBar, useNavBarScrollDivider } from '../../components/nav-bar/NavBar'
import { applyMobileColorScheme, paletteForScheme } from '../../theme/mobile-theme'
import { MobileBotPanelHeader, type PanelTab } from './MobileBotPanelHeader'

type MockAnimatedInterpolation = {
  read: () => number
  config: { inputRange: readonly number[]; outputRange: readonly number[]; extrapolate?: string }
}

vi.mock('react-native', () => {
  class MockAnimatedValue {
    value: number
    constructor(initial: number) {
      this.value = initial
    }
    setValue(next: number) {
      this.value = next
    }
    interpolate(config: {
      inputRange: readonly number[]
      outputRange: readonly number[]
      extrapolate?: string
    }): MockAnimatedInterpolation {
      return {
        config,
        read: () => {
          const [inMin, inMax] = config.inputRange
          const [outMin, outMax] = config.outputRange
          const ratio = (this.value - inMin) / (inMax - inMin)
          const clamped = config.extrapolate === 'clamp' ? Math.max(0, Math.min(1, ratio)) : ratio
          return outMin + clamped * (outMax - outMin)
        }
      }
    }
  }
  return {
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Animated: {
      View: 'AnimatedView',
      ScrollView: 'AnimatedScrollView',
      Value: MockAnimatedValue,
      event:
        (mapping: [{ nativeEvent: { contentOffset: { y: MockAnimatedValue } } }]) =>
        (event: { nativeEvent: { contentOffset: { y: number } } }) => {
          mapping[0].nativeEvent.contentOffset.y.setValue(event.nativeEvent.contentOffset.y)
        },
      timing: () => ({ start: () => {}, stop: () => {} })
    },
    Easing: { bezier: () => (t: number) => t },
    useColorScheme: () => 'dark',
    AppState: { addEventListener: () => ({ remove() {} }) },
    Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) }
  }
})
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => true
}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerSelection: () => {}
}))
vi.mock('../../components/controls/MobileSegmentedControl', () => ({
  MobileSegmentedControl: (props: Record<string, unknown>) =>
    createElement('SegmentedControl', props)
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
  applyMobileColorScheme('dark')
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

function styleOf(node: ReactTestInstance): Record<string, unknown> {
  const style = node.props.style
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style
  return Object.assign({}, ...[resolved].flat(Infinity).filter(Boolean))
}

function readOpacity(value: unknown): number {
  if (
    typeof value === 'object' &&
    value !== null &&
    'read' in value &&
    typeof value.read === 'function'
  ) {
    const result: unknown = value.read()
    if (typeof result === 'number') {
      return result
    }
  }
  throw new Error('Expected animated interpolation opacity')
}

function emitScroll(handler: unknown, y: number): void {
  if (typeof handler !== 'function') {
    throw new Error('Expected scroll handler function')
  }
  handler({ nativeEvent: { contentOffset: { y } } })
}

function PanelHeaderHarness({
  tab,
  onHandle
}: {
  tab: PanelTab
  onHandle: (handle: ReturnType<typeof useNavBarScrollDivider>) => void
}) {
  const scrollDivider = useNavBarScrollDivider()
  useEffect(() => {
    onHandle(scrollDivider)
  }, [onHandle, scrollDivider])
  useEffect(() => {
    scrollDivider.reset()
  }, [tab, scrollDivider])
  return createElement(MobileBotPanelHeader, {
    name: 'Build bot',
    sub: 'Codex · Studio Mac',
    docked: false,
    onBack: () => {},
    tab,
    onTab: () => {},
    needsYou: 3,
    needsYouOnly: false,
    onNeedsYouOnly: () => {},
    onSettings: () => {},
    dividerOpacity: scrollDivider.dividerOpacity
  })
}

describe('MobileBotPanelHeader scroll-only hairline', () => {
  it('hides the static bottom hairline at rest, fades it in on scroll, and resets on tab switch or unmount', () => {
    let divider!: ReturnType<typeof useNavBarScrollDivider>
    act(() => {
      tree = create(
        createElement(PanelHeaderHarness, {
          tab: 'items',
          onHandle: (next) => {
            divider = next
          }
        })
      )
    })

    const chrome = tree!.root.find(
      (node) => isHost(node, 'View') && styleOf(node).borderBottomWidth === 1
    )
    expect(styleOf(chrome).borderBottomColor).toBe('transparent')

    const hairline = tree!.root.find((node) => isHost(node, 'AnimatedView'))
    const opacity = styleOf(hairline).opacity
    expect(readOpacity(opacity)).toBe(0)

    emitScroll(divider.scrollProps.onScroll, -12)
    expect(readOpacity(opacity)).toBe(0)

    emitScroll(divider.scrollProps.onScroll, 6)
    expect(readOpacity(opacity)).toBe(0.5)

    emitScroll(divider.scrollProps.onScroll, 40)
    expect(readOpacity(opacity)).toBe(1)

    // Unmounting the active list clears scrollY so no phantom hairline lingers.
    divider.scrollProps.ref(null)
    expect(readOpacity(opacity)).toBe(0)

    // Switching tabs also clears scrollY.
    emitScroll(divider.scrollProps.onScroll, 40)
    expect(readOpacity(opacity)).toBe(1)
    act(() => {
      tree!.update(
        createElement(PanelHeaderHarness, {
          tab: 'chats',
          onHandle: (next) => {
            divider = next
          }
        })
      )
    })
    expect(readOpacity(opacity)).toBe(0)
  })

  it('keeps the static bottom hairline on NavBar when dividerOpacity is omitted', () => {
    act(() => {
      tree = create(createElement(NavBar, { title: 'Settings' }))
    })
    const chrome = tree!.root.find(
      (node) => isHost(node, 'View') && styleOf(node).borderBottomWidth === 1
    )
    expect(styleOf(chrome).borderBottomColor).toBe(paletteForScheme('dark').borderSubtle)
    expect(tree!.root.findAll((node) => isHost(node, 'AnimatedView'))).toHaveLength(0)
  })
})

describe('SectionHeader Option A prominent variant', () => {
  it.each(['dark', 'light'] as const)(
    'renders 17px Semibold primary title, baseline-aligned muted tabular count, and trailing chevron (%s)',
    (scheme) => {
      applyMobileColorScheme(scheme)
      const palette = paletteForScheme(scheme)
      act(() => {
        tree = create(
          createElement(SectionHeader, {
            title: 'Needs you',
            count: 3,
            variant: 'prominent',
            expanded: true,
            onToggle: () => {}
          })
        )
      })

      const pressables = tree!.root.findAll((node) => isHost(node, 'Pressable'))
      expect(pressables).toHaveLength(2)
      const [labelButton, chevronButton] = pressables
      expect(styleOf(labelButton)).toMatchObject({
        minHeight: 44,
        paddingTop: 16,
        paddingBottom: 6
      })
      expect(styleOf(chevronButton)).toMatchObject({
        minHeight: 44,
        paddingTop: 16,
        paddingBottom: 6
      })

      // Trailing chevron lives in the second sibling Pressable, never leading left.
      expect(labelButton.findAll((node) => isHost(node, 'ChevronDown'))).toHaveLength(0)
      expect(chevronButton.findAll((node) => isHost(node, 'ChevronDown'))).toHaveLength(1)

      const titleGroup = labelButton.find(
        (node) => isHost(node, 'View') && styleOf(node).alignItems === 'baseline'
      )
      const [titleText, countText] = titleGroup.findAll((node) => isHost(node, 'Text'))
      expect(titleText.props.children).toBe('Needs you')
      expect(styleOf(titleText)).toMatchObject({
        fontSize: 17,
        lineHeight: 23,
        fontWeight: '600',
        color: palette.textPrimary
      })
      expect(countText.props.children).toBe(3)
      expect(styleOf(countText)).toMatchObject({
        color: palette.textMuted,
        fontVariant: ['tabular-nums']
      })
      expect(styleOf(countText).backgroundColor).toBeUndefined()
    }
  )

  it('keeps the default 14px secondary SectionHeader styling unchanged for other callers', () => {
    const palette = paletteForScheme('dark')
    act(() => {
      tree = create(createElement(SectionHeader, { title: 'General', count: 2 }))
    })
    const texts = tree!.root.findAll((node) => isHost(node, 'Text'))
    expect(styleOf(texts[0])).toMatchObject({
      fontSize: 14,
      lineHeight: 19,
      fontWeight: '500',
      color: palette.textSecondary
    })
  })
})
