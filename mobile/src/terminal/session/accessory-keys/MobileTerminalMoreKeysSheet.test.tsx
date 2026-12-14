import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { TERMINAL_RAIL_KEY_IDS } from '../../key-input/terminal-accessory-layout'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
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

// The mocks render hosts by name, which the renderer's element type doesn't model.
const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

// Every controller field the sheet wrapper reads, typed as the controller types it.
type SheetFields = Pick<
  MobileSessionController,
  | 'activeHandle'
  | 'activeSessionTab'
  | 'customKeys'
  | 'setShowCustomKeyModal'
  | 'setDeleteKeyTarget'
  | 'visibleBuiltInAccessoryKeys'
  | 'terminalModes'
  | 'canPaste'
  | 'canSend'
  | 'isAttaching'
  | 'isAttachmentBusy'
  | 'attachImage'
  | 'toggleDisplayMode'
  | 'handleAccessoryKey'
  | 'dockKeys'
  | 'handlePaste'
>
type DockKeys = MobileSessionController['dockKeys']

const fields: SheetFields = {
  activeHandle: 'term-1',
  activeSessionTab: null,
  customKeys: [],
  setShowCustomKeyModal: vi.fn<SheetFields['setShowCustomKeyModal']>(),
  setDeleteKeyTarget: vi.fn<SheetFields['setDeleteKeyTarget']>(),
  visibleBuiltInAccessoryKeys: [],
  terminalModes: new Map(),
  canPaste: true,
  canSend: true,
  isAttaching: false,
  isAttachmentBusy: false,
  attachImage: vi.fn<SheetFields['attachImage']>(),
  toggleDisplayMode: vi.fn<SheetFields['toggleDisplayMode']>(),
  handleAccessoryKey: vi.fn<SheetFields['handleAccessoryKey']>(),
  dockKeys: {
    modifiers: NO_STICKY_MODIFIERS,
    tapModifier: vi.fn<DockKeys['tapModifier']>(),
    takeModifiers: vi.fn<DockKeys['takeModifiers']>(() => NO_STICKY_MODIFIERS),
    chordInput: vi.fn<DockKeys['chordInput']>(() => null),
    sendKey: vi.fn<DockKeys['sendKey']>(),
    interceptTypedCharacter: vi.fn<DockKeys['interceptTypedCharacter']>(() => false)
  },
  handlePaste: vi.fn<SheetFields['handlePaste']>()
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member MobileTerminalMoreKeysSheet reads; it reads no other member, and the key row it embeds is mocked, so nothing else reaches the controller.
const controller = fields as MobileSessionController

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
  return tree!.root.find((node) => isHost(node, 'Sheet')).props
}

it('keeps the sheet as it was for tablets', () => {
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
