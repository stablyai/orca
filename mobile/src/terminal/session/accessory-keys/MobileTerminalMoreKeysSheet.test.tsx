import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { TERMINAL_RAIL_KEY_IDS } from '../../key-input/terminal-accessory-layout'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import { MobileTerminalMoreKeysSheet } from './MobileTerminalMoreKeysSheet'
import { planPhoneTerminalKeyRows } from './phone-terminal-key-rows'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('../../../storage/mirrored-storage-keys', () => ({ persistMirrored: vi.fn() }))
vi.mock('../pane-layout/terminal-phone-display-mode', () => ({
  isTerminalPhoneDisplayMode: () => true
}))
// Capture what the wrapper hands the sheet; the sheet itself renders those props unchanged.
vi.mock('./TerminalMoreKeysSheet', () => ({ TerminalMoreKeysSheet: 'Sheet' }))

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

const controller = {
  activeHandle: 'term-1',
  activeSessionTab: null,
  customKeys: [],
  setShowCustomKeyModal: vi.fn(),
  setDeleteKeyTarget: vi.fn(),
  visibleBuiltInAccessoryKeys: TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalModes: new Map(),
  canPaste: true,
  canSend: true,
  isAttaching: false,
  attachImage: vi.fn(),
  toggleDisplayMode: vi.fn(),
  handleAccessoryKey: vi.fn(),
  dockKeys: { sendKey: vi.fn() },
  handlePaste: vi.fn()
} as unknown as MobileSessionController

function sheetProps(
  besideRail: boolean,
  phoneRows: ReturnType<typeof planPhoneTerminalKeyRows> | null
) {
  act(() => {
    tree = create(
      createElement(MobileTerminalMoreKeysSheet, {
        controller,
        visible: true,
        besideRail,
        phoneRows,
        onClose: () => {}
      })
    )
  })
  return tree!.root.findByType('Sheet' as never).props
}

it('keeps the one-row sheet as it was for tablets and the page build', () => {
  const props = sheetProps(false, null)
  expect(props.showClose).toBe(false)
  expect(props.rowKeyIds).toBe(TERMINAL_RAIL_KEY_IDS)
  expect(props.builtInKeys).toBe(TERMINAL_ACCESSORY_KEY_DEFINITIONS)
})

it('keeps the Duo rail sheet as it was', () => {
  const props = sheetProps(true, planPhoneTerminalKeyRows({ width: 390, fontScale: 1 }))
  expect(props.showClose).toBe(false)
  expect(props.rowKeyIds.has('enter')).toBe(false)
  expect(props.builtInKeys).toBe(TERMINAL_ACCESSORY_KEY_DEFINITIONS)
})

it('gives the native phone a Close and leaves out the keys its rows show, Enter included', () => {
  const props = sheetProps(false, planPhoneTerminalKeyRows({ width: 390, fontScale: 1 }))
  expect(props.showClose).toBe(true)
  expect(props.rowKeyIds.has('enter')).toBe(true)
  expect(props.rowKeyIds.has('tab')).toBe(true)
})

it('lists keys the phone rows had no room for first', () => {
  const props = sheetProps(false, planPhoneTerminalKeyRows({ width: 360, fontScale: 2 }))
  expect(props.rowKeyIds.has('tab')).toBe(false)
  expect(props.builtInKeys.slice(0, 2).map((key: { id: string }) => key.id)).toEqual([
    'tab',
    'arrowLeft'
  ])
  expect(props.builtInKeys.filter((key: { id: string }) => key.id === 'tab')).toHaveLength(1)
})
