import { keybindingValidationFailure } from '#shared/keybindings/keybinding-diagnostic-copy'
import { isKeybindingSequence } from '#shared/keybindings/parser'
import type { KeybindingActionId, KeybindingValidationResult } from '#shared/keybindings/types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

// Insecure web origins can read the clipboard only during a native paste gesture.
export function isClipboardEventPasteRequired(isWebClient = isWebClientLocation()): boolean {
  return isWebClient && typeof navigator.clipboard?.readText !== 'function'
}

export function validateTerminalPasteBindings(
  actionId: KeybindingActionId,
  result: KeybindingValidationResult | string[],
  isWebClient?: boolean
): KeybindingValidationResult | string[] {
  return actionId === 'terminal.paste' &&
    Array.isArray(result) &&
    result.some(isKeybindingSequence) &&
    isClipboardEventPasteRequired(isWebClient)
    ? keybindingValidationFailure('sequenceUnsupported')
    : result
}
