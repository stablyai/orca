import { createElement, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useTerminalDockKeys } from './use-terminal-dock-keys'

vi.mock('../../../platform/haptics/haptics', () => ({ triggerSelection: vi.fn() }))

let dock: ReturnType<typeof useTerminalDockKeys>
let tree: ReactTestRenderer | null = null
const sendInput = vi.fn(async () => undefined)
const setNativeProps = vi.fn()
const field = {
  current: { setNativeProps, setSelection: vi.fn() }
} as unknown as RefObject<TextInputInstance | null>

function Harness() {
  dock = useTerminalDockKeys({ activeHandle: 'tab-1', sendInput })
  return null
}

beforeEach(() => {
  sendInput.mockClear()
  setNativeProps.mockClear()
  act(() => {
    tree = create(createElement(Harness))
  })
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

/** Taps a key-row modifier, then types `next` into a field that held `previous`. */
function typeWithModifier(modifier: 'shift' | 'ctrl', previous: string, next: string): boolean {
  act(() => dock.tapModifier(modifier))
  let intercepted = false
  act(() => {
    intercepted = dock.interceptTypedCharacter(previous, next, field)
  })
  return intercepted
}

// No key combo encodes é; it was dropped and the one-shot Shift used up.
it('lets a character no combo can encode through as text and keeps the modifier held', () => {
  expect(typeWithModifier('shift', 'caf', 'café')).toBe(false)
  expect(setNativeProps).not.toHaveBeenCalled()
  expect(sendInput).not.toHaveBeenCalled()
  expect(dock.modifiers.shift).toBe('once')
})

it('still sends Shift and a letter as a combo', () => {
  expect(typeWithModifier('shift', '', 'a')).toBe(true)
  expect(setNativeProps).toHaveBeenCalledWith({ text: '' })
  expect(sendInput).toHaveBeenCalledWith(expect.objectContaining({ bytes: 'A' }))
  expect(dock.modifiers.shift).toBe('off')
})

it('still sends Ctrl+C as the interrupt byte', () => {
  expect(typeWithModifier('ctrl', '', 'c')).toBe(true)
  expect(sendInput).toHaveBeenCalledWith(expect.objectContaining({ bytes: '\x03' }))
})
