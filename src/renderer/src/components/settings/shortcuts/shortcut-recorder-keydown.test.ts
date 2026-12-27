import type React from 'react'
import { describe, expect, it } from 'vitest'
import {
  processShortcutRecorderKeyDown,
  type ShortcutRecorderKeyDownEvent
} from './shortcut-recorder-keydown'

function makeRecorderEvent(overrides: Partial<ShortcutRecorderKeyDownEvent>): {
  event: ShortcutRecorderKeyDownEvent
  wasPrevented: () => boolean
} {
  let prevented = false
  const event: ShortcutRecorderKeyDownEvent = {
    key: 'a',
    code: 'KeyA',
    keyCode: 65,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    nativeEvent: { isComposing: false },
    preventDefault: () => {
      prevented = true
    },
    stopPropagation: () => {},
    ...overrides
  }
  return { event, wasPrevented: () => prevented }
}

describe('processShortcutRecorderKeyDown', () => {
  it('allows Tab and Shift+Tab to leave the recorder for draft actions while keeping Enter, Backspace, and Ctrl+Tab recordable', () => {
    let chords: string[] = ['Mod+F12']
    const setRecordedChords: React.Dispatch<React.SetStateAction<string[]>> = (update) => {
      chords = typeof update === 'function' ? update(chords) : update
    }
    let cancelled = false

    const tab = makeRecorderEvent({ key: 'Tab', code: 'Tab', keyCode: 9 })
    processShortcutRecorderKeyDown({
      event: tab.event,
      actionId: 'editor.save',
      platform: 'linux',
      supportsSequenceRecording: true,
      recordedChords: chords,
      doubleTapDetector: null,
      setRecordedChords,
      onCancelRecording: () => {
        cancelled = true
      },
      onCapture: () => {},
      onClearError: () => {}
    })
    expect(tab.wasPrevented()).toBe(false)
    expect(chords).toEqual(['Mod+F12'])
    expect(cancelled).toBe(false)

    const shiftTab = makeRecorderEvent({ key: 'Tab', code: 'Tab', keyCode: 9, shiftKey: true })
    processShortcutRecorderKeyDown({
      event: shiftTab.event,
      actionId: 'editor.save',
      platform: 'linux',
      supportsSequenceRecording: true,
      recordedChords: chords,
      doubleTapDetector: null,
      setRecordedChords,
      onCancelRecording: () => {
        cancelled = true
      },
      onCapture: () => {},
      onClearError: () => {}
    })
    expect(shiftTab.wasPrevented()).toBe(false)
    expect(chords).toEqual(['Mod+F12'])

    const enter = makeRecorderEvent({ key: 'Enter', code: 'Enter', keyCode: 13 })
    processShortcutRecorderKeyDown({
      event: enter.event,
      actionId: 'editor.save',
      platform: 'linux',
      supportsSequenceRecording: true,
      recordedChords: chords,
      doubleTapDetector: null,
      setRecordedChords,
      onCancelRecording: () => {},
      onCapture: () => {},
      onClearError: () => {}
    })
    expect(enter.wasPrevented()).toBe(true)
    expect(chords).toEqual(['Mod+F12', 'Enter'])

    const backspace = makeRecorderEvent({ key: 'Backspace', code: 'Backspace', keyCode: 8 })
    processShortcutRecorderKeyDown({
      event: backspace.event,
      actionId: 'editor.save',
      platform: 'linux',
      supportsSequenceRecording: true,
      recordedChords: chords,
      doubleTapDetector: null,
      setRecordedChords,
      onCancelRecording: () => {},
      onCapture: () => {},
      onClearError: () => {}
    })
    expect(backspace.wasPrevented()).toBe(true)
    expect(chords).toEqual(['Mod+F12', 'Enter', 'Backspace'])

    const ctrlTab = makeRecorderEvent({ key: 'Tab', code: 'Tab', keyCode: 9, ctrlKey: true })
    processShortcutRecorderKeyDown({
      event: ctrlTab.event,
      actionId: 'editor.save',
      platform: 'linux',
      supportsSequenceRecording: true,
      recordedChords: chords,
      doubleTapDetector: null,
      setRecordedChords,
      onCancelRecording: () => {},
      onCapture: () => {},
      onClearError: () => {}
    })
    expect(ctrlTab.wasPrevented()).toBe(true)
    expect(chords).toEqual(['Mod+F12', 'Enter', 'Backspace', 'Mod+Tab'])
  })
})
