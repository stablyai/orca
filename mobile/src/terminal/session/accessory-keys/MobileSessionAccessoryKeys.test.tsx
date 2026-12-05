import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { ViewStyle } from 'react-native'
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
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) },
  useWindowDimensions: () => ({ width: 375, height: 667, fontScale: 1, scale: 2 })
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
  | 'activeHandle'
  | 'insets'
  | 'isAttaching'
  | 'terminalModes'
  | 'visibleBuiltInAccessoryKeys'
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
      hold: () => () => {}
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
    activeHandle: 'term-1',
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    isAttaching: false,
    terminalModes: new Map(),
    visibleBuiltInAccessoryKeys: [],
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member MobileSessionAccessoryKeys and its open keys read while rendering (their destructures plus activeHandleRef); they read no other member in any variant, and the open keys' pickers and dialogs, which read more, are never pressed here.
  return { controller: fields as MobileSessionController, sent }
}

function render(
  controller: MobileSessionController,
  variant: TerminalAccessoryKeysVariant,
  dockHeight: number | null = null
) {
  act(() => {
    tree = create(
      createElement(MobileSessionAccessoryKeys, {
        controller,
        variant,
        onMoreKeys: () => {},
        dockHeight
      })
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
// One entry of a bar key's flattened style: a style object, or a condition that was off.
type BarKeyStyle = ViewStyle | false | null | undefined
const styleOf = (node: ReactTestInstance) => node.props.style({ pressed: false }).flat()

function tap(node: ReactTestInstance) {
  act(() => {
    node.props.onPressIn?.({ type: 'touchstart', nativeEvent: {} })
    node.props.onPress({ type: 'press', nativeEvent: {} })
  })
}

it('puts only Paste ↑ ↓ ⌫ Enter More on the phone bar, as full-size keys with no hit slop', () => {
  const root = render(fakeController().controller, 'phoneBar')
  expect(labels(root)).toEqual([
    'Paste from clipboard',
    'Arrow Up',
    'Arrow Down',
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

it('words only Enter, draws Paste, ⌫ and More as icons, and makes every key a button', () => {
  const root = render(fakeController().controller, 'phoneBar')
  const faces = pressables(root).map((node) =>
    node
      .findAll(
        (child) =>
          isHost(child, 'Text') ||
          ['ClipboardPaste', 'Delete', 'Ellipsis'].includes(String(child.type))
      )
      .map((face) => (isHost(face, 'Text') ? face.props.children : String(face.type)))
  )
  expect(faces).toEqual([['ClipboardPaste'], ['↑'], ['↓'], ['Delete'], ['Enter'], ['Ellipsis']])
  expect(pressables(root).map((node) => node.props.accessibilityRole)).toEqual([
    'button',
    'button',
    'button',
    'button',
    'button',
    'button'
  ])
})

it.each([
  ['Paste from clipboard', 'ClipboardPaste', 20],
  ['Backspace', 'Delete', 21],
  ['More keys and actions', 'Ellipsis', 20]
])('draws %s as a %s icon at a readable size, named only by its key', (label, icon, size) => {
  const root = render(fakeController().controller, 'phoneBar')
  const key = byLabel(root, label)
  const face = key.find((node) => isHost(node, icon))
  expect(face.props.size).toBe(size)
  // The arrows' foreground, the theme's primary text.
  const arrowText = byLabel(root, 'Arrow Up').find((node) => isHost(node, 'Text'))
  expect(face.props.color).toBe(arrowText.props.style.color)
  expect(face.props.accessibilityLabel).toBeUndefined()
  expect(key.props.accessibilityLabel).toBe(label)
})

it('gives More a faint outline when no Ctrl or Alt is held', () => {
  const idle = styleOf(
    byLabel(render(fakeController().controller, 'phoneBar'), 'More keys and actions')
  )
  const outline = idle.findLast(
    (style: BarKeyStyle): style is ViewStyle => !!style && 'borderColor' in style
  )
  expect(outline).toHaveProperty('borderColor')
  expect(outline?.borderColor).not.toBe('transparent')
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
  const fills = (label: string) =>
    styleOf(byLabel(root, label)).filter(
      (style: BarKeyStyle) => style && ('backgroundColor' in style || 'flexGrow' in style)
    )
  expect(fills('Enter')).toEqual(fills('Arrow Up'))
  const enterText = byLabel(root, 'Enter').find((node) => isHost(node, 'Text'))
  const arrowText = byLabel(root, 'Arrow Up').find((node) => isHost(node, 'Text'))
  expect(enterText.props.style.color).toBe(arrowText.props.style.color)
})

it('sends ⌫ through the key row path and repeats it while held', () => {
  const hold = vi.fn<(delay?: number) => () => void>(() => () => {})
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
  expect(labels(root)[0]).toBe('Paste from clipboard')
})

const layoutEvent = (width: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width, height: 0 } }
})
const bar = (root: ReactTestInstance) =>
  root.find((node) => isHost(node, 'View') && typeof node.props.onLayout === 'function')
const measuredEnter = (root: ReactTestInstance) =>
  root.find((node) => isHost(node, 'Text') && node.props['aria-hidden'] === true)

// Enter at 14 pt is about 38 pt wide.
function layOut(root: ReactTestInstance, barWidth: number, enterWidth = 38) {
  act(() => {
    measuredEnter(root).props.onLayout(layoutEvent(enterWidth))
    bar(root).props.onLayout(layoutEvent(barWidth))
  })
}

it('moves ⌫ to ⋯ on a bar too narrow for six full-size keys, and back when it widens', () => {
  const { controller } = fakeController()
  const root = render(controller, 'phoneBar')
  // Six keys need 24 + 5 × 8 + 5 × 48 + Enter's 54 = 358 pt.
  layOut(root, 357)
  expect(labels(root)).toEqual([
    'Paste from clipboard',
    'Arrow Up',
    'Arrow Down',
    'Enter',
    'More keys and actions'
  ])
  layOut(root, 358)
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

it('keeps an ↑ hold through a rerender while ⌫ sits in ⋯', () => {
  let holding = false
  const { controller } = fakeController({
    stopAccessoryRepeat: () => {
      holding = false
    },
    cancelAccessoryRepeat: () => {
      holding = false
    },
    prepareAccessoryPress: () => ({
      tap: async () => true,
      hold: () => {
        holding = true
        return () => {
          holding = false
        }
      }
    })
  })
  const root = render(controller, 'phoneBar')
  layOut(root, 320)
  act(() => {
    byLabel(root, 'Arrow Up').props.onPressIn({ type: 'touchstart', nativeEvent: {} })
    byLabel(root, 'Arrow Up').props.onLongPress()
  })
  expect(holding).toBe(true)
  // The dock rerenders on terminal output; ⌫'s leaving was handled once, when it left.
  act(() => {
    tree!.update(
      createElement(MobileSessionAccessoryKeys, {
        controller,
        variant: 'phoneBar',
        onMoreKeys: () => {}
      })
    )
  })
  expect(holding).toBe(true)
})

it('cancels a hold of ⌫ whichever way it moves, back onto the bar too', () => {
  const { controller } = fakeController()
  const root = render(controller, 'phoneBar')
  layOut(root, 320)
  vi.mocked(controller.cancelAccessoryRepeat).mockClear()
  layOut(root, 375)
  expect(labels(root)).toContain('Backspace')
  expect(controller.cancelAccessoryRepeat).toHaveBeenCalledTimes(1)
})

it('shows exactly one ⌫ across the bar and its open keys, through every layout', () => {
  const root = render(fakeController().controller, 'phoneBar', 300)
  const backspaces = () => labels(root).filter((label) => label === 'Backspace').length
  expect(backspaces()).toBe(1)
  for (const width of [349, 350, 320, 375]) {
    layOut(root, width)
    expect(backspaces()).toBe(1)
  }
})

it('keeps ⌫ in ⋯ when a large text size would cut Enter short beside it', () => {
  const root = render(fakeController().controller, 'phoneBar')
  // Enter at twice the text size.
  layOut(root, 375, 76)
  expect(labels(root)).not.toContain('Backspace')
  layOut(root, 430, 76)
  expect(labels(root)).toContain('Backspace')
})

it('settles on the first layout: the answer never feeds back into what it measures', () => {
  const root = render(fakeController().controller, 'phoneBar')
  const measured = () => [
    bar(root).props.style,
    measuredEnter(root).props.style,
    measuredEnter(root).props.children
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
