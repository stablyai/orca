import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'

// Only the page edits files; the app's own fields scroll to their caret by themselves.
export function placeTextInputCaret(
  input: TextInputInstance | null,
  offset: number,
  { focus }: { top: number | null; focus: boolean }
): void {
  input?.setSelection(offset, offset)
  if (focus) {
    input?.focus()
  }
}

export function readTextInputCaret(
  _input: TextInputInstance | null
): { offset: number; top: number | null } | null {
  return null
}

export function useTextInputCaretInSight(_input: RefObject<TextInputInstance | null>): void {}

export function useCaretAfterOpeningText(
  _input: RefObject<TextInputInstance | null>,
  _autoFocus: boolean | undefined
): void {}
