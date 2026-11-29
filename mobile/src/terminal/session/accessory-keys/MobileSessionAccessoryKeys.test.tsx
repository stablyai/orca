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

// Every controller field the key row reads, typed as the controller types it.
type KeyRowFields = Pick<
  MobileSessionController,
  | 'customKeys'
  | 'setDeleteKeyTarget'
  | 'canPaste'
  | 'canSend'
  | 'handleAccessoryKey'
  | 'stopAccessoryRepeat'
  | 'cancelAccessoryRepeat'
  | 'prepareAccessoryPress'
  | 'handlePaste'
  | 'dockKeys'
  | 'activeSessionTab'
  | 'terminals'
  | 'smartRailEnabled'
  | 'activeHandleRef'
>
type DockKeys = MobileSessionController['dockKeys']

function fakeController(
  overrides: Partial<KeyRowFields> = {},
  modifiers: StickyModifiers = NO_STICKY_MODIFIERS
) {
  const sent: string[] = []
  const fields: KeyRowFields = {
    customKeys: [{ id: 'k1', label: 'ls', bytes: 'ls\r', enter: false, visible: true }],
    setDeleteKeyTarget: vi.fn<KeyRowFields['setDeleteKeyTarget']>(),
    canPaste: true,
    canSend: true,
    handleAccessoryKey: vi.fn<KeyRowFields['handleAccessoryKey']>(),
    stopAccessoryRepeat: vi.fn<KeyRowFields['stopAccessoryRepeat']>(),
    cancelAccessoryRepeat: vi.fn<KeyRowFields['cancelAccessoryRepeat']>(),
    prepareAccessoryPress: vi.fn<KeyRowFields['prepareAccessoryPress']>((input) => ({
      tap: async () => {
        sent.push(input.bytes)
        return true
      },
      hold: () => {}
    })),
    handlePaste: vi.fn<KeyRowFields['handlePaste']>(),
    dockKeys: {
      modifiers,
      tapModifier: vi.fn<DockKeys['tapModifier']>(),
      takeModifiers: vi.fn<DockKeys['takeModifiers']>(() => modifiers),
      chordInput: vi.fn<DockKeys['chordInput']>(() => null),
      sendKey: vi.fn<DockKeys['sendKey']>(),
      interceptTypedCharacter: vi.fn<DockKeys['interceptTypedCharacter']>(() => false)
    },
    activeSessionTab: null,
    terminals: [],
    smartRailEnabled: false,
    activeHandleRef: { current: 'term-1' },
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member MobileSessionAccessoryKeys reads (its destructure plus activeHandleRef); it reads no other member in any variant, and its children get only these values.
  return { controller: fields as MobileSessionController, sent }
}

function render(controller: MobileSessionController, variant: TerminalAccessoryKeysVariant) {
  act(() => {
    tree = create(
      createElement(MobileSessionAccessoryKeys, { controller, variant, onMoreKeys: () => {} })
    )
  })
  return tree!.root
}

// The mocks render hosts by name, which the renderer's element type doesn't model.
const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

const pressables = (root: ReactTestInstance) => root.findAll((node) => isHost(node, 'Pressable'))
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

it('puts only ↑ ↓ Paste ⌫ Enter More on the phone bar, as full-size keys with no hit slop', () => {
  const root = render(fakeController().controller, 'phoneBar')
  expect(labels(root)).toEqual([
    'Arrow Up',
    'Arrow Down',
    'Paste from clipboard',
    'Backspace',
    'Enter',
    'More keys and actions'
  ])
  for (const node of pressables(root)) {
    expect(node.props.hitSlop).toBeUndefined()
    expect(styleOf(node)).toContainEqual(expect.objectContaining({ height: 48, minWidth: 48 }))
  }
  expect(root.findAll((node) => isHost(node, 'ScrollView'))).toHaveLength(0)
})

it('names Paste, Enter and More in words, and exposes the held keys as buttons', () => {
  const root = render(fakeController().controller, 'phoneBar')
  const words = pressables(root).map((node) =>
    node.findAll((child) => isHost(child, 'Text')).map((text) => text.props.children)
  )
  expect(words).toEqual([['↑'], ['↓'], ['Paste'], ['⌫'], ['Enter'], ['More']])
  expect(pressables(root).map((node) => node.props.accessibilityRole)).toEqual([
    'button',
    'button',
    'button',
    'button',
    'button',
    'button'
  ])
})

it('shows the press on every bar key', () => {
  const root = render(fakeController().controller, 'phoneBar')
  for (const node of pressables(root)) {
    const pressed = node.props.style({ pressed: true }).flat().filter(Boolean)
    expect(pressed.at(-1)).toHaveProperty('opacity')
  }
})

it('draws Enter like its neighbours, with no fill or width of its own', () => {
  const root = render(fakeController().controller, 'phoneBar')
  expect(styleOf(byLabel(root, 'Enter'))).toEqual(styleOf(byLabel(root, 'Paste from clipboard')))
  const enterText = byLabel(root, 'Enter').find((node) => isHost(node, 'Text'))
  const pasteText = byLabel(root, 'Paste from clipboard').find((node) => isHost(node, 'Text'))
  expect(enterText.props.style).toEqual(pasteText.props.style)
})

it('sends ⌫ through the key row path and repeats it while held', () => {
  const hold = vi.fn<(delay?: number) => void>()
  const sent: string[] = []
  const { controller } = fakeController({
    prepareAccessoryPress: vi.fn<KeyRowFields['prepareAccessoryPress']>((input) => ({
      tap: async () => {
        sent.push(input.bytes)
        return true
      },
      hold
    }))
  })
  const root = render(controller, 'phoneBar')
  tap(byLabel(root, 'Backspace'))
  expect(sent).toEqual(['\x7f'])
  act(() => {
    byLabel(root, 'Backspace').props.onPressIn({ type: 'touchstart', nativeEvent: {} })
    byLabel(root, 'Backspace').props.onLongPress()
  })
  expect(hold).toHaveBeenCalledTimes(1)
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

const layoutEvent = (width: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width, height: 0 } }
})
const bar = (root: ReactTestInstance) =>
  root.find((node) => isHost(node, 'View') && typeof node.props.onLayout === 'function')
const measuredWords = (root: ReactTestInstance) =>
  root.findAll((node) => isHost(node, 'Text') && node.props['aria-hidden'] === true)

// English words at 14 pt: Paste and Enter about 38 pt wide, More about 37.
function layOut(root: ReactTestInstance, barWidth: number, wordWidths = [38, 38, 37]) {
  act(() => {
    measuredWords(root).forEach((node, index) =>
      node.props.onLayout(layoutEvent(wordWidths[index]))
    )
    bar(root).props.onLayout(layoutEvent(barWidth))
  })
}

it('moves ⌫ to ⋯ on a bar too narrow for six full-size keys, and back when it widens', () => {
  const { controller } = fakeController()
  const root = render(controller, 'phoneBar')
  layOut(root, 320)
  expect(labels(root)).not.toContain('Backspace')
  layOut(root, 375)
  expect(labels(root)[3]).toBe('Backspace')
  layOut(root, 320)
  expect(labels(root)).not.toContain('Backspace')
  expect(controller.cancelAccessoryRepeat).toHaveBeenCalled()
})

it('ends only a keyboard hold of ⌫ that leaves the bar, so an assistive click sends after it returns', () => {
  const { controller, sent } = fakeController()
  const root = render(controller, 'phoneBar')
  const keydown = { type: 'keydown', nativeEvent: {} }
  const assistiveClick = { type: 'click', nativeEvent: { detail: 0 } }
  act(() => {
    byLabel(root, 'Backspace').props.onPressIn(keydown)
    byLabel(root, 'Arrow Up').props.onPressIn(keydown)
  })
  layOut(root, 320)
  expect(labels(root)).not.toContain('Backspace')
  layOut(root, 375)
  act(() => {
    // The arrow's press is still down: its button's click mustn't send again.
    byLabel(root, 'Arrow Up').props.onPress(assistiveClick)
    byLabel(root, 'Backspace').props.onPress(assistiveClick)
  })
  expect(sent).toEqual(['\x7f'])
})

it('keeps ⌫ in ⋯ when long words would be cut short beside it', () => {
  const root = render(fakeController().controller, 'phoneBar')
  // Turkish Yapıştır and Daha fazla.
  layOut(root, 375, [62, 38, 74])
  expect(labels(root)).not.toContain('Backspace')
  layOut(root, 430, [62, 38, 74])
  expect(labels(root)).toContain('Backspace')
})

it('settles on the first layout: the answer never feeds back into what it measures', () => {
  const root = render(fakeController().controller, 'phoneBar')
  const measured = () => [
    bar(root).props.style,
    ...measuredWords(root).map((node) => [node.props.style, node.props.children])
  ]
  const before = measured()
  layOut(root, 320)
  expect(measured()).toEqual(before)
  const settled = tree!.toJSON()
  layOut(root, 320)
  expect(tree!.toJSON()).toEqual(settled)
})

it('pastes without sending Enter', () => {
  const handlePaste = vi.fn<KeyRowFields['handlePaste']>()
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

it('keeps the scrolling row as it was for tablets', () => {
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
