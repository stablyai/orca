import { describe, expect, it } from 'vitest'
import {
  isArmedInputModesState,
  TerminalArmedInputModes,
  type ArmedInputModesState
} from './terminal-armed-input-modes'

describe('TerminalArmedInputModes handover snapshot', () => {
  it('restores the ?1004 arming identity a rebuilt scanner would otherwise lose', () => {
    const modes = new TerminalArmedInputModes()
    modes.applyPrivateMode(1004, true)
    modes.applyPrivateMode(1006, true)
    const snapshot = modes.snapshotArmedInputModes()
    expect(isArmedInputModesState(snapshot)).toBe(true)

    const restored = new TerminalArmedInputModes()
    expect(restored.focusReportingArming).toBeNull()
    restored.restoreArmedInputModes(snapshot)
    expect(restored.focusReportingArming).toBe(1)
    expect(restored.hostOwnsFocusReporting).toBe(true)
  })

  it('preserves the arming count so a later re-arm is a new arming', () => {
    const modes = new TerminalArmedInputModes()
    modes.applyPrivateMode(1004, true)
    const restored = new TerminalArmedInputModes()
    restored.restoreArmedInputModes(modes.snapshotArmedInputModes())
    restored.applyPrivateMode(1004, false)
    restored.applyPrivateMode(1004, true)
    expect(restored.focusReportingArming).toBe(2)
  })

  it('preserves kitty flags and stacks across a restore', () => {
    const modes = new TerminalArmedInputModes()
    modes.applyKittyKeyboard('>', '3')
    const restored = new TerminalArmedInputModes()
    restored.restoreArmedInputModes(modes.snapshotArmedInputModes())
    expect(restored.snapshotArmedInputModes()).toEqual(modes.snapshotArmedInputModes())
    restored.applyKittyKeyboard('<', '1')
    expect(restored.snapshotArmedInputModes().kittyFlags).toBe(0)
    expect(restored.snapshotArmedInputModes().kittyMainStack).toEqual([])
  })

  it('ignores a malformed state instead of arming invented modes', () => {
    const modes = new TerminalArmedInputModes()
    modes.applyPrivateMode(1004, true)
    const before = modes.snapshotArmedInputModes()
    modes.restoreArmedInputModes({
      ...before,
      owners: [['not-a-mode', 'host']],
      focusReportingArmings: -1
    } as unknown as ArmedInputModesState)
    expect(modes.snapshotArmedInputModes()).toEqual(before)
    expect(isArmedInputModesState({ ...before, enableOwner: 'nobody' })).toBe(false)
    expect(isArmedInputModesState({ ...before, kittyMainStack: ['x'] })).toBe(false)
    expect(isArmedInputModesState(null)).toBe(false)
  })
})
