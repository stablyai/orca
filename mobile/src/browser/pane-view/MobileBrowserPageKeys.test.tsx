import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileBrowserPageKeys } from './MobileBrowserPageKeys'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  useColorScheme: () => 'dark',
  AppState: { addEventListener: () => ({ remove() {} }) },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) }
}))

vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

vi.mock('../../platform/haptics/haptics', () => ({
  triggerMediumImpact: vi.fn()
}))

vi.mock('../../platform/keyboard/keyboard-persisting-taps', () => ({
  useKeyboardPersistingTaps: () => undefined
}))

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

describe('MobileBrowserPageKeys', () => {
  let tree: ReactTestRenderer | null = null

  afterEach(() => {
    const mounted = tree
    tree = null
    if (mounted) {
      act(() => mounted.unmount())
    }
  })

  function renderKeys(props?: {
    onPaste?: () => void
    onKey?: (key: string) => void
    onDone?: () => void
  }) {
    const onKey = props?.onKey ?? vi.fn()
    const onDone = props?.onDone ?? vi.fn()
    act(() => {
      tree = create(
        createElement(MobileBrowserPageKeys, {
          bottomInset: 0,
          keyboardLift: 300,
          hostPlatform: 'darwin',
          onKey,
          onDone,
          onPaste: props?.onPaste
        })
      )
    })
    return { onKey, onDone, root: tree!.root }
  }

  it('renders Paste button outside horizontal ScrollView alongside Hide keyboard and invokes onPaste', () => {
    const onPaste = vi.fn()
    const { root } = renderKeys({ onPaste })

    const scrollViews = root.findAll((node) => isHost(node, 'ScrollView'))
    expect(scrollViews).toHaveLength(1)
    const scrollView = scrollViews[0]
    expect(scrollView.props.horizontal).toBe(true)
    expect(scrollView.props.keyboardShouldPersistTaps).toBe('always')

    // Esc, Tab, Shift+Tab and arrows live inside the scroll view.
    expect(
      scrollView.findAll(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Esc'
      )
    ).toHaveLength(1)
    expect(
      scrollView.findAll(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'ArrowUp'
      )
    ).toHaveLength(1)

    // Paste and Hide keyboard stay pinned outside the scroll view.
    expect(
      scrollView.findAll(
        (node) =>
          isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Paste from clipboard'
      )
    ).toHaveLength(0)
    expect(
      scrollView.findAll(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Hide keyboard'
      )
    ).toHaveLength(0)

    const pasteButton = root.find(
      (node) =>
        isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Paste from clipboard'
    )
    expect(pasteButton.props.accessibilityRole).toBe('button')
    expect(pasteButton.findAll((node) => isHost(node, 'ClipboardPaste'))).toHaveLength(1)
    expect(
      root.findAll(
        (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Hide keyboard'
      )
    ).toHaveLength(1)

    act(() => {
      pasteButton.props.onPress()
    })
    expect(onPaste).toHaveBeenCalledTimes(1)
  })

  it('hides Paste during held-modifier mode and restores it after Cancel', () => {
    const onPaste = vi.fn()
    const { root } = renderKeys({ onPaste })

    const escButton = root.find(
      (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Esc'
    )
    act(() => {
      escButton.props.onLongPress()
    })

    expect(
      root.findAll(
        (node) =>
          isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Paste from clipboard'
      )
    ).toHaveLength(0)

    const cancelButton = root.find(
      (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Cancel'
    )
    act(() => {
      cancelButton.props.onPress()
    })

    expect(
      root.findAll(
        (node) =>
          isHost(node, 'Pressable') && node.props.accessibilityLabel === 'Paste from clipboard'
      )
    ).toHaveLength(1)
  })
})
