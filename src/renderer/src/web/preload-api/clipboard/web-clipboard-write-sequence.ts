import { createClipboardWriteSequence } from '../../../../../shared/clipboard/clipboard-write-sequence'
import { isServingExecCommandCopy } from './web-clipboard-copy-fallback'

const CAPTURE = { capture: true }

/** Counts browser-native copies (inputs, context menus, Ctrl+C) too, but not the fallback's own copy event. */
export function createWebClipboardWriteSequence(
  target: Pick<EventTarget, 'addEventListener'> | null = typeof window === 'undefined'
    ? null
    : window
) {
  const sequence = createClipboardWriteSequence()
  const onNativeCopy = (): void => {
    if (!isServingExecCommandCopy()) {
      sequence.advance()
    }
  }
  target?.addEventListener('copy', onNativeCopy, CAPTURE)
  target?.addEventListener('cut', onNativeCopy, CAPTURE)
  return sequence
}
