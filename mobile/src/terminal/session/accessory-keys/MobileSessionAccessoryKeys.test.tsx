import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import {
  NO_STICKY_MODIFIERS,
  type StickyModifiers
} from '../../key-input/terminal-sticky-modifiers'
import {
  MobileSessionAccessoryKeys,
  type TerminalAccessoryKeysVariant
} from './MobileSessionAccessoryKeys'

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

function fakeController(
  overrides: Partial<MobileSessionController> = {},
  modifiers: StickyModifiers = NO_STICKY_MODIFIERS
) {
  const sent: string[] = []
  const fake = {
    customKeys: [{ id: 'k1', label: 'ls', bytes: 'ls\r', visible: true }],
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
      modifiers,
      chordInput: () => null,
      takeModifiers: () => modifiers,
      tapModifier: vi.fn()
    },
    activeSessionTab: null,
    terminals: [],
    smartRailEnabled: false,
    activeHandleRef: { current: 'term-1' },
    ...overrides
  }
  if (!isKeyRowController(fake)) {
    throw new Error('the fake controller is missing fields the key row reads')
  }
  return { controller: fake, sent }
}

// The key row reads only the fields fakeController sets; check those rather than assert the whole controller.
function isKeyRowController(value: object): value is MobileSessionController {
  return 'dockKeys' in value && 'prepareAccessoryPress' in value && 'canSend' in value
}

function render(controller: MobileSessionController, variant: TerminalAccessoryKeysVariant) {
  act(() => {
    tree = create(
      createElement(MobileSessionAccessoryKeys, { controller, variant, onMoreKeys: () => {} })
    )
  })
  return tree!.root
}

const pressables = (root: ReactTestInstance) => root.findAll((node) => node.type === 'Pressable')
const labels = (root: ReactTestInstance) =>
  pressables(root).map((node) => node.props.accessibilityLabel)
const byLabel = (root: ReactTestInstance, label: string) =>
  pressables(root).find((node) => node.props.accessibilityLabel === label)!
const styleOf = (node: ReactTestInstance) => node.props.style({ pressed: false }).flat()

function tap(node: ReactTestInstance) {
  act(() => {
    node.props.onPressIn?.({ type: 'touchstart', nativeEvent: {} })
    node.props.onPress({ type: 'press', nativeEvent: {} })
  })
}

it('puts only ↑ ↓ Paste Enter More on the phone bar, as full-size keys with no hit slop', () => {
  const root = render(fakeController().controller, 'phoneBar')
  expect(labels(root)).toEqual([
    'Arrow Up',
    'Arrow Down',
    'Paste from clipboard',
    'Enter',
    'More keys and actions'
  ])
  for (const node of pressables(root)) {
    expect(node.props.hitSlop).toBeUndefined()
    expect(styleOf(node)).toContainEqual(expect.objectContaining({ height: 48, minWidth: 48 }))
  }
  expect(root.findAll((node) => node.type === 'ScrollView')).toHaveLength(0)
})

it('names Paste, Enter and More in words, and exposes the held arrows as buttons', () => {
  const root = render(fakeController().controller, 'phoneBar')
  const words = pressables(root).map((node) =>
    node.findAll((child) => child.type === 'Text').map((text) => text.props.children)
  )
  expect(words).toEqual([['↑'], ['↓'], ['Paste'], ['Enter'], ['More']])
  expect(pressables(root).map((node) => node.props.accessibilityRole)).toEqual([
    'button',
    'button',
    'button',
    'button',
    'button'
  ])
})

it('shows the press on every bar key, the filled Enter included', () => {
  const root = render(fakeController().controller, 'phoneBar')
  for (const node of pressables(root)) {
    const pressed = node.props.style({ pressed: true }).flat().filter(Boolean)
    expect(pressed.at(-1)).toHaveProperty('opacity')
  }
})

it('sends Enter once per tap through the key row path', () => {
  const { controller, sent } = fakeController()
  const root = render(controller, 'phoneBar')
  tap(byLabel(root, 'Enter'))
  expect(sent).toEqual(['\r'])
})

it('sends ↑ then Enter in order', () => {
  const { controller, sent } = fakeController()
  const root = render(controller, 'phoneBar')
  tap(byLabel(root, 'Arrow Up'))
  tap(byLabel(root, 'Enter'))
  expect(sent).toEqual(['\x1b[A', '\r'])
})

it('keeps the Paste slot, disabled, when the clipboard reports nothing to paste', () => {
  const root = render(fakeController({ canPaste: false }).controller, 'phoneBar')
  const paste = byLabel(root, 'Paste from clipboard')
  expect(paste.props.disabled).toBe(true)
  expect(paste.props.accessibilityState).toEqual({ disabled: true })
  expect(labels(root)[2]).toBe('Paste from clipboard')
})

it('pastes without sending Enter', () => {
  const handlePaste = vi.fn(async () => {})
  const { controller, sent } = fakeController({ handlePaste })
  tap(byLabel(render(controller, 'phoneBar'), 'Paste from clipboard'))
  expect(handlePaste).toHaveBeenCalledTimes(1)
  expect(sent).toEqual([])
})

it('outlines More while a Ctrl held from the sheet waits for the next key', () => {
  const held = render(
    fakeController({}, { ...NO_STICKY_MODIFIERS, ctrl: 'once' }).controller,
    'phoneBar'
  )
  const heldStyle = styleOf(byLabel(held, 'More keys and actions'))
  act(() => tree?.unmount())
  const idle = render(fakeController().controller, 'phoneBar')
  expect(heldStyle.filter(Boolean).length).toBe(
    styleOf(byLabel(idle, 'More keys and actions')).filter(Boolean).length + 1
  )
})

it('gives the sheet the rest of the key row, without its own ⋯, Paste or custom keys', () => {
  const root = render(fakeController().controller, 'sheet')
  expect(labels(root)).toEqual([
    'Escape',
    'Tab',
    'Control',
    'Alt',
    'Arrow Up',
    'Arrow Down',
    'Arrow Left',
    'Arrow Right',
    'Backspace'
  ])
})

it('keeps the scrolling row as it was for tablets and the page build', () => {
  const root = render(fakeController().controller, 'row')
  expect(labels(root)).toEqual([
    'Escape',
    'Tab',
    'Control',
    'Alt',
    'Arrow Up',
    'Arrow Down',
    'Arrow Left',
    'Arrow Right',
    'Backspace',
    'Paste from clipboard',
    'Send ls',
    'More keys and actions'
  ])
})
