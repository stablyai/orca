import { describe, expect, it } from 'vitest'
import {
  parseXcodeScreenSize,
  xcodeGestureCommand,
  xcodeTapCommand,
  xcodeTypeCommand
} from './xcode-interaction-commands'

const screen = { width: 402, height: 874 }

describe('Xcode DeviceInteraction command codec', () => {
  it('maps normalized input to Xcode point commands', () => {
    expect(xcodeTapCommand(0.5, 0.25, screen)).toBe('t 201 218.5')
    expect(xcodeTapCommand(1.4, -1, screen)).toBe('t 402 0')
    expect(
      xcodeGestureCommand(
        [
          { type: 'begin', x: 0.5, y: 0.9 },
          { type: 'move', x: 0.5, y: 0.5 },
          { type: 'end', x: 0.5, y: 0.1 }
        ],
        screen
      )
    ).toBe('mt [201 786.6] 0.05 [201 437] 0.05 [201 87.4] 0')
  })

  it('escapes text so kbd types it verbatim', () => {
    expect(xcodeTypeCommand('a  b\\u{0041}\nc\t')).toBe(
      'sender keyboard kbd a  b\\u{005C}u{0041}\\u{000A}c\\u{0009}'
    )
  })

  it('reads the screen size from the first Window frame of a hierarchy dump', () => {
    const hierarchy = [
      'Device orientation: Unknown',
      '------------------------',
      "Application, pid: 61162, label: ' '",
      ' Window, {{0.0, 0.0}, {402.0, 874.0}}, hitPoint: {201.0, 437.0}',
      '  Other, {{0.0, 0.0}, {402.0, 100.0}}, hitPoint: {201.0, 50.0}'
    ].join('\n')
    expect(parseXcodeScreenSize(hierarchy)).toEqual(screen)
    expect(parseXcodeScreenSize('Application, pid: 1')).toBeNull()
  })
})
