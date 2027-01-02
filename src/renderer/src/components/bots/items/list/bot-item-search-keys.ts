// Plain-key guard for Items panel search (ignores IME composition and modifier chords).
import type React from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export const isPlainSearchKey = (event: React.KeyboardEvent): boolean =>
  !event.defaultPrevented &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey &&
  !isImeOwnedKeyboardEvent(event)
