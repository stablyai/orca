import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
import { MobileSessionAccessoryKeys } from './MobileSessionAccessoryKeys'
import { planPhoneTerminalKeyRows } from './phone-terminal-key-rows'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  ScrollView: 'ScrollView',
  Pressable: 'Pressable',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('expo-haptics', () => ({}))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars?.[name]))
}))
// Agent icons load images; these tests leave Smart Rail off.
vi.mock('./MobileSessionSmartKeys', () => ({ MobileSessionSmartKeys: 'SmartKeys' }))

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function fakeController(overrides: Partial<MobileSessionController> = {}) {
  const sent: string[] = []
  const controller = {
    customKeys: [],
    setDeleteKeyTarget: vi.fn(),
    canPaste: true,
    canSend: true,
    handleAccessoryKey: vi.fn(),
    stopAccessoryRepeat: vi.fn(),
    cancelAccessoryRepeat: vi.fn(),
    prepareAccessoryPress: (input: { bytes: string }) => ({
      tap: async () => {
        sent.push(input.bytes)
        return true
      },
      hold: () => {}
    }),
    handlePaste: vi.fn(async () => {}),
    dockKeys: {
      modifiers: NO_STICKY_MODIFIERS,
      chordInput: () => null,
      takeModifiers: () => NO_STICKY_MODIFIERS,
      tapModifier: vi.fn()
    },
    activeSessionTab: null,
    terminals: [],
    smartRailEnabled: false,
    activeHandleRef: { current: 'term-1' },
    ...overrides
  } as unknown as MobileSessionController
  return { controller, sent }
}

function render(controller: MobileSessionController, width = 390) {
  act(() => {
    tree = create(
      createElement(MobileSessionAccessoryKeys, {
        controller,
        phoneRows: planPhoneTerminalKeyRows({ width, fontScale: 1 }),
        moreKeysOpen: false,
        onMoreKeys: () => {}
      })
    )
  })
  return tree!.root
}

const pressables = (root: ReactTestInstance) => root.findAll((node) => node.type === 'Pressable')
const byLabel = (root: ReactTestInstance, label: string) =>
  pressables(root).find((node) => node.props.accessibilityLabel === label)!

function tap(node: ReactTestInstance) {
  act(() => {
    node.props.onPressIn?.({ type: 'touchstart', nativeEvent: {} })
    node.props.onPress({ type: 'press', nativeEvent: {} })
  })
}

it('shows Paste and Enter on the rows with full-size keys and no overlapping hit slop', () => {
  const root = render(fakeController().controller)
  const rows = root.findAll(
    (node) =>
      node.type === 'View' &&
      Array.isArray(node.props.style) &&
      'gap' in (node.props.style[1] ?? {})
  )
  expect(rows).toHaveLength(2)
  const labels = pressables(root).map((node) => node.props.accessibilityLabel)
  expect(labels).toEqual([
    'Escape',
    'Tab',
    'Control',
    'Alt',
    'Backspace',
    'More keys and actions',
    'Arrow Left',
    'Arrow Up',
    'Arrow Down',
    'Arrow Right',
    'Paste from clipboard',
    'Enter'
  ])
  for (const node of pressables(root)) {
    expect(node.props.hitSlop).toBeUndefined()
  }
})

it('sends Enter once per tap through the key row path', () => {
  const { controller, sent } = fakeController()
  const root = render(controller)
  tap(byLabel(root, 'Enter'))
  expect(sent).toEqual(['\r'])
})

it('keeps the Paste slot, disabled, when the clipboard reports nothing to paste', () => {
  const handlePaste = vi.fn(async () => {})
  const root = render(fakeController({ canPaste: false, handlePaste }).controller)
  const paste = byLabel(root, 'Paste from clipboard')
  expect(paste.props.disabled).toBe(true)
  expect(paste.props.accessibilityState).toEqual({ disabled: true })
  const labels = pressables(root).map((node) => node.props.accessibilityLabel)
  expect(labels.indexOf('Paste from clipboard')).toBe(labels.indexOf('Enter') - 1)
})

it('pastes from an available clipboard without sending Enter', () => {
  const handlePaste = vi.fn(async () => {})
  const { controller, sent } = fakeController({ handlePaste })
  const root = render(controller)
  tap(byLabel(root, 'Paste from clipboard'))
  expect(handlePaste).toHaveBeenCalledTimes(1)
  expect(sent).toEqual([])
})

it('keeps the user’s own keys in a strip above the rows', () => {
  const root = render(
    fakeController({
      customKeys: [{ id: 'k1', label: 'ls', bytes: 'ls\r', visible: true }]
    } as Partial<MobileSessionController>).controller
  )
  const strip = root.findByType('ScrollView' as never)
  expect(
    strip.findAll((node) => node.type === 'Pressable').map((n) => n.props.accessibilityLabel)
  ).toEqual(['Send ls'])
  expect(byLabel(root, 'Enter')).toBeDefined()
})

it('keeps the one scrolling row when no phone rows are planned', () => {
  act(() => {
    tree = create(
      createElement(MobileSessionAccessoryKeys, {
        controller: fakeController().controller,
        phoneRows: null,
        moreKeysOpen: false,
        onMoreKeys: () => {}
      })
    )
  })
  const labels = pressables(tree!.root).map((node) => node.props.accessibilityLabel)
  expect(labels).not.toContain('Enter')
  expect(labels.at(-1)).toBe('More keys and actions')
})
