import { expect, it, vi } from 'vitest'
import {
  phoneDockColumns,
  phoneDockHeight,
  PHONE_DOCK_MAX_HEIGHT,
  PHONE_DOCK_MIN_HEIGHT
} from './phone-dock-geometry'

// The styles module builds themed sheets with react-native; the geometry needs only its sizes.
vi.mock('./terminal-dock-styles', () => ({ PHONE_BAR_KEY_SIZE: 48, PHONE_DOCK_PADDING: 8 }))
vi.mock('../../../theme/mobile-theme', () => ({ spacing: { sm: 8 } }))

const metrics = (rows: number, rowPitch?: number) => ({
  cursorY: 0,
  contentBottomRow: 0,
  rows,
  altScreen: false,
  rowPitch
})

it('caps the open keys and keeps three rows of terminal above them', () => {
  expect(phoneDockHeight({ terminalHeight: 900, keyboardLift: 0, metrics: metrics(45, 20) })).toBe(
    PHONE_DOCK_MAX_HEIGHT
  )
  expect(phoneDockHeight({ terminalHeight: 400, keyboardLift: 0, metrics: metrics(20, 20) })).toBe(
    340
  )
})

it('counts the keyboard once, from its lift over the dock', () => {
  // A 320×568 phone with the keyboard up: about 380 pt of terminal, 216 pt of keyboard.
  expect(
    phoneDockHeight({ terminalHeight: 380, keyboardLift: 216, metrics: metrics(21, 18) })
  ).toBe(380 - 216 - 54)
})

it('has no room when not even one 48 pt row fits', () => {
  // Landscape with the keyboard up.
  expect(
    phoneDockHeight({ terminalHeight: 200, keyboardLift: 150, metrics: metrics(11, 18) })
  ).toBeNull()
  expect(
    phoneDockHeight({
      terminalHeight: PHONE_DOCK_MIN_HEIGHT + 53,
      keyboardLift: 0,
      metrics: metrics(5, 18)
    })
  ).toBeNull()
  expect(
    phoneDockHeight({
      terminalHeight: PHONE_DOCK_MIN_HEIGHT + 54,
      keyboardLift: 0,
      metrics: metrics(5, 18)
    })
  ).toBe(PHONE_DOCK_MIN_HEIGHT)
})

it('works from the row count, or a default pitch, before the terminal reports one', () => {
  expect(phoneDockHeight({ terminalHeight: 400, keyboardLift: 0, metrics: metrics(40) })).toBe(370)
  expect(phoneDockHeight({ terminalHeight: 400, keyboardLift: 0, metrics: undefined })).toBe(346)
})

it('opens nothing over a terminal that has no frame yet', () => {
  expect(phoneDockHeight({ terminalHeight: 0, keyboardLift: 0, metrics: undefined })).toBeNull()
})

it('drops columns at a narrow width or a large text size instead of shrinking labels', () => {
  const grid = { gap: 8, longestLabel: 6, columns: 3 }
  expect(phoneDockColumns({ ...grid, width: 359, fontScale: 1 })).toBe(3)
  expect(phoneDockColumns({ ...grid, width: 304, fontScale: 1 })).toBe(3)
  expect(phoneDockColumns({ ...grid, width: 304, fontScale: 2 })).toBe(2)
  expect(phoneDockColumns({ ...grid, width: 304, fontScale: 3.1 })).toBe(1)
  // Function keys at 320 pt: four across until the text grows.
  expect(phoneDockColumns({ columns: 4, gap: 8, longestLabel: 3, width: 304, fontScale: 1 })).toBe(
    4
  )
  expect(
    phoneDockColumns({ columns: 4, gap: 8, longestLabel: 5, width: 304, fontScale: 1.5 })
  ).toBe(3)
})
