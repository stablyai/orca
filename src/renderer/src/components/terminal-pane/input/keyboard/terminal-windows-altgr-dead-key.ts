type DeadKeyTrackedEvent = Pick<
  KeyboardEvent,
  'type' | 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing'
>

const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'])

export type TerminalWindowsAltGrDeadKeyGuard = {
  /** Observes every key event xterm offers the pane; true means xterm must not handle this keydown. */
  shouldBypassXterm: (event: DeadKeyTrackedEvent, kittyKeyboardFlags: number) => boolean
}

function isSingleCharacter(key: string): boolean {
  return Array.from(key).length === 1
}

/**
 * Windows AltGr dead keys whose keydown reports a printable key (AZERTY AltGr+2 is `é`) fire no keypress,
 * and Orca keeps the AltGraph keydown from xterm, so xterm never arms its dead-key state. It then sends the
 * next key on keydown and cancels it, and Chromium drops the composed character instead (#71037).
 * After such a chord, hand only the next printable key to Chromium's keypress path; arrows, Backspace,
 * Escape, Tab and modifier chords stay on xterm's keydown path and are never held back.
 */
export function createTerminalWindowsAltGrDeadKeyGuard(
  isWindows: boolean
): TerminalWindowsAltGrDeadKeyGuard {
  let chordWithoutKeypress = false
  return {
    shouldBypassXterm: (event, kittyKeyboardFlags) => {
      if (!isWindows) {
        return false
      }
      if (event.type === 'keypress') {
        // The chord produced text, so it was not a dead key.
        chordWithoutKeypress = false
        return false
      }
      if (event.type !== 'keydown' || MODIFIER_KEYS.has(event.key) || event.isComposing) {
        return false
      }
      const followsDeadKey = chordWithoutKeypress
      chordWithoutKeypress =
        event.ctrlKey && event.altKey && !event.metaKey && isSingleCharacter(event.key)
      return (
        followsDeadKey &&
        // Kitty modes encode printable keys on keydown; keep them on xterm's path.
        kittyKeyboardFlags === 0 &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        isSingleCharacter(event.key)
      )
    }
  }
}
