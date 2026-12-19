import { describe, expect, it } from 'vitest'
import {
  browserFileImportSuccessMessage,
  browserImportSuccessMessage
} from './browser-import-success-messages'

describe('browser cookie import success wording', () => {
  it('uses the singular for a one-cookie import', () => {
    expect(browserImportSuccessMessage(1, 'Google Chrome', undefined)).toBe(
      'Imported 1 cookie from Google Chrome.'
    )
    expect(browserImportSuccessMessage(1, 'Google Chrome', 'Work')).toBe(
      'Imported 1 cookie from Google Chrome (Work).'
    )
    expect(browserFileImportSuccessMessage(1)).toBe('Imported 1 cookie from file.')
  })

  it('keeps the plural for multiple cookies', () => {
    expect(browserImportSuccessMessage(2, 'Google Chrome', undefined)).toBe(
      'Imported 2 cookies from Google Chrome.'
    )
    expect(browserImportSuccessMessage(3, 'Google Chrome', 'Work')).toBe(
      'Imported 3 cookies from Google Chrome (Work).'
    )
    expect(browserFileImportSuccessMessage(4)).toBe('Imported 4 cookies from file.')
  })
})
