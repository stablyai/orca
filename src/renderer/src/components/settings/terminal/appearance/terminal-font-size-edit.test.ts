import { expect, it } from 'vitest'
import {
  hasPendingTerminalFontSizeDraft,
  terminalFontSizeKeyAction
} from './terminal-font-size-edit'

it('cancels only an out-of-range draft and lets Escape close Settings otherwise', () => {
  expect(hasPendingTerminalFontSizeDraft('30', 14)).toBe(true)
  expect(terminalFontSizeKeyAction('Escape', true)).toBe('cancel')
  expect(hasPendingTerminalFontSizeDraft('16', 16)).toBe(false)
  expect(terminalFontSizeKeyAction('Escape', false)).toBeNull()
  expect(terminalFontSizeKeyAction('Enter', false)).toBe('commit')
})
