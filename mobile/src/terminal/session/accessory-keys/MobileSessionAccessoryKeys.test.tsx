import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
import { MobileSessionAccessoryKeys } from './MobileSessionAccessoryKeys'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
}))
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  return { ClipboardPaste: Icon, Ellipsis: Icon }
})
vi.mock('../../../theme/themed-styles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) })
}))
vi.mock('../../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({ textPrimary: '#111111' })
}))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../../platform/keyboard/keyboard-persisting-taps', () => ({
  useKeyboardPersistingTaps: () => () => {}
}))
vi.mock('../../live-input/terminal-live-accessory-input', () => ({
  createTerminalLiveAccessoryInput: (key: { id: string; bytes: string }) => ({
    bytes: key.bytes
  })
}))
vi.mock('./terminal-dock-styles', () => ({
  TERMINAL_ARROW_HIT_SLOP: { top: 0, bottom: 0 },
  TERMINAL_KEY_HIT_SLOP: { top: 0, bottom: 0, left: 0, right: 0 },
  terminalDockStylesSheet: {}
}))
vi.mock('./use-terminal-key-row-touch', () => ({
  isAccessibilityClick: (event: { type: string; nativeEvent?: { detail?: number } }) =>
    event.type === 'click' && event.nativeEvent?.detail === 0,
  useTerminalKeyRowTouch: () => ({
    shown: null,
    rowTouchHandlers: {},
    onScroll: () => {},
    arm: () => {},
    disarm: () => {},
    stillArmed: () => true,
    fire: (_id: string, _event: unknown, action: () => void) => action()
  })
}))
vi.mock('./use-keyboard-button-presses', () => ({
  useKeyboardButtonPresses: () => ({ isActive: () => false, start: vi.fn(), release: vi.fn() })
}))
vi.mock('./use-keyboard-hold-release', () => ({
  useKeyboardHoldRelease: () => ({ pressIn: vi.fn(), end: vi.fn(), claim: vi.fn() })
}))
vi.mock('./MobileSessionSmartKeys', () => ({ MobileSessionSmartKeys: 'SmartKeys' }))
vi.mock('./MobileSessionLatchKeys', () => ({ MobileSessionLatchKeys: 'LatchKeys' }))
vi.mock('./MobileSessionRowCustomKeys', () => ({ MobileSessionRowCustomKeys: 'RowCustomKeys' }))
vi.mock('./MobileTerminalPhoneDockKeys', () => ({ MobileTerminalPhoneDockKeys: 'PhoneDockKeys' }))
vi.mock('./MobileTerminalToolbar', () => ({ MobileTerminalToolbar: 'Toolbar' }))
vi.mock('./send-agent-smart-key', () => ({ sendAgentSmartKey: vi.fn() }))
vi.mock('../../../session/tabs/mobile-terminal-tab-agent', () => ({
  resolveMobileTerminalTabSmartKeys: () => null
}))

type RowFields = Pick<
  MobileSessionController,
  | 'activeSessionTab'
  | 'canPaste'
  | 'canSend'
  | 'cancelAccessoryRepeat'
  | 'dockKeys'
  | 'handlePaste'
  | 'prepareAccessoryPress'
  | 'smartRailEnabled'
  | 'stopAccessoryRepeat'
  | 'terminals'
>
type DockKeys = MobileSessionController['dockKeys']

function rowController(canSend: boolean) {
  const tap = vi.fn(async () => true)
  const prepareAccessoryPress = vi.fn<RowFields['prepareAccessoryPress']>(() => ({
    tap,
    hold: vi.fn()
  }))
  const fields: RowFields = {
    activeSessionTab: null,
    canPaste: false,
    canSend,
    cancelAccessoryRepeat: vi.fn(),
    dockKeys: {
      modifiers: NO_STICKY_MODIFIERS,
      tapModifier: vi.fn<DockKeys['tapModifier']>(),
      takeModifiers: vi.fn<DockKeys['takeModifiers']>(() => NO_STICKY_MODIFIERS),
      chordInput: vi.fn<DockKeys['chordInput']>(() => null),
      sendKey: vi.fn<DockKeys['sendKey']>(),
      interceptTypedCharacter: vi.fn<DockKeys['interceptTypedCharacter']>(() => false)
    },
    handlePaste: vi.fn<RowFields['handlePaste']>(),
    prepareAccessoryPress,
    smartRailEnabled: false,
    stopAccessoryRepeat: vi.fn(),
    terminals: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is type-checked against every controller member MobileSessionAccessoryKeys reads; children are mocked and no other member is used.
  return { controller: fields as MobileSessionController, prepareAccessoryPress, tap }
}

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function renderRow(canSend = true) {
  const result = rowController(canSend)
  act(() => {
    tree = create(
      createElement(MobileSessionAccessoryKeys, {
        controller: result.controller,
        variant: 'row',
        onMoreKeys: () => {}
      })
    )
  })
  return result
}

function labelled(label: string): ReactTestInstance {
  return tree!.root.find(
    (node) => isHost(node, 'Pressable') && node.props.accessibilityLabel === label
  )
}

it('pins Enter beside More on the tablet key row, outside the scroll', () => {
  renderRow()
  const scroll = tree!.root.find((node) => isHost(node, 'ScrollView'))
  const enter = labelled('Enter')
  const more = labelled('More keys and actions')
  expect(scroll.findAll((node) => node === enter)).toHaveLength(0)
  expect(enter.parent).toBe(more.parent)
})

it('sends a carriage return when the pinned Enter is pressed', () => {
  const { prepareAccessoryPress, tap } = renderRow()
  act(() => {
    labelled('Enter').props.onPress({ type: 'press', nativeEvent: {} })
  })
  expect(prepareAccessoryPress).toHaveBeenCalledTimes(1)
  expect(prepareAccessoryPress.mock.calls[0]![0]).toEqual({ bytes: '\r' })
  expect(tap).toHaveBeenCalledTimes(1)
})

it('disables the pinned Enter when the terminal cannot receive input', () => {
  renderRow(false)
  expect(labelled('Enter').props.disabled).toBe(true)
})
