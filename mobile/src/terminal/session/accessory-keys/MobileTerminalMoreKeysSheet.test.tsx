import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { TERMINAL_RAIL_KEY_IDS } from '../../key-input/terminal-accessory-layout'
import { MobileTerminalMoreKeysSheet } from './MobileTerminalMoreKeysSheet'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('../../../storage/mirrored-storage-keys', () => ({ persistMirrored: vi.fn() }))
vi.mock('../pane-layout/terminal-phone-display-mode', () => ({
  isTerminalPhoneDisplayMode: () => true
}))
// Capture what the wrapper hands the sheet and the key row it embeds.
vi.mock('./TerminalMoreKeysSheet', () => ({ TerminalMoreKeysSheet: 'Sheet' }))
vi.mock('./MobileSessionAccessoryKeys', () => ({ MobileSessionAccessoryKeys: 'KeyRow' }))

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

const fake = {
  activeHandle: 'term-1',
  activeSessionTab: null,
  customKeys: [],
  setShowCustomKeyModal: vi.fn(),
  setDeleteKeyTarget: vi.fn(),
  visibleBuiltInAccessoryKeys: [],
  terminalModes: new Map(),
  canPaste: true,
  canSend: true,
  isAttaching: false,
  attachImage: vi.fn(),
  toggleDisplayMode: vi.fn(),
  handleAccessoryKey: vi.fn(),
  dockKeys: { sendKey: vi.fn() },
  handlePaste: vi.fn()
}

// The sheet wrapper reads only the fields above; check those rather than assert the whole controller.
function isSheetController(value: object): value is MobileSessionController {
  return 'visibleBuiltInAccessoryKeys' in value && 'dockKeys' in value && 'handlePaste' in value
}
if (!isSheetController(fake)) {
  throw new Error('the fake controller is missing fields the sheet reads')
}
const controller = fake

function sheetProps(besideRail: boolean, phoneBar: boolean) {
  act(() => {
    tree = create(
      createElement(MobileTerminalMoreKeysSheet, {
        controller,
        visible: true,
        besideRail,
        phoneBar,
        onClose: () => {}
      })
    )
  })
  return tree!.root.find((node) => node.type === 'Sheet').props
}

it('keeps the sheet as it was for tablets and the page build', () => {
  const props = sheetProps(false, false)
  expect(props.showClose).toBe(false)
  expect(props.keyRow).toBeNull()
  expect(props.rowKeyIds).toBe(TERMINAL_RAIL_KEY_IDS)
})

it('keeps the Duo rail sheet as it was', () => {
  const props = sheetProps(true, true)
  expect(props.showClose).toBe(false)
  expect(props.keyRow).toBeNull()
  // A shell on the Duo: its rail shows Esc, Tab and the arrows; Enter stays in the sheet.
  expect(props.rowKeyIds.has('escape')).toBe(true)
  expect(props.rowKeyIds.has('enter')).toBe(false)
})

it('gives the phone bar a Close, the rest of the key row, and leaves out Enter', () => {
  const props = sheetProps(false, true)
  expect(props.showClose).toBe(true)
  expect(props.keyRow.props.variant).toBe('sheet')
  expect(props.rowKeyIds.has('enter')).toBe(true)
  expect(props.rowKeyIds.has('escape')).toBe(true)
})
