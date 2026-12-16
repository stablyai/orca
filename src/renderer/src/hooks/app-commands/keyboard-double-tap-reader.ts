import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent,
  type DetectedDoubleTap,
  type ModifierDoubleTapEventType
} from '../../../../shared/keybindings/modifier-double-tap-detector'
import { textInputOwnsComposition } from '../../../../shared/keybindings/text-input-shortcut-policy'

export type KeyboardDoubleTapReader = {
  /** Idempotent per event, so an earlier owner and the global dispatcher share one gesture. */
  readKeyDown: (event: KeyboardEvent) => DetectedDoubleTap | null
  readKeyUp: (event: KeyboardEvent) => void
  reset: () => void
}

export function createKeyboardDoubleTapReader(): KeyboardDoubleTapReader {
  const detector = new ModifierDoubleTapDetector()
  let lastKeyDown: { event: KeyboardEvent; detected: DetectedDoubleTap | null } | null = null

  const process = (
    event: KeyboardEvent,
    type: ModifierDoubleTapEventType
  ): DetectedDoubleTap | null => {
    if (textInputOwnsComposition(event)) {
      detector.reset()
      return null
    }
    return detector.process(
      toModifierDoubleTapEvent({
        type,
        code: event.code,
        key: event.key,
        shift: event.shiftKey,
        control: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey,
        isAutoRepeat: event.repeat
      }),
      Date.now()
    )
  }

  return {
    readKeyDown: (event) => {
      if (lastKeyDown?.event !== event) {
        lastKeyDown = { event, detected: process(event, 'keyDown') }
      }
      return lastKeyDown.detected
    },
    readKeyUp: (event) => {
      process(event, 'keyUp')
    },
    reset: () => detector.reset()
  }
}
