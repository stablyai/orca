import { describe, expect, it } from 'vitest'
import { proseDirection } from './prose-direction'

describe('proseDirection', () => {
  it('keeps an English sentence automatic when Persian appears only inside quotes', () => {
    expect(proseDirection('The plain text is clean «دي» and moving on.')).toBe('auto')
    expect(proseDirection('Say "سلام" to the lock screen.')).toBe('auto')
    expect(proseDirection('Size 12" and "سلام" here.')).toBe('auto')
  })

  it('makes any other Persian text right to left', () => {
    expect(proseDirection('This is دی clean.')).toBe('rtl')
    expect(proseDirection('«سلام»')).toBe('rtl')
    expect(proseDirection('Hello «دی» و ادامه')).toBe('rtl')
  })

  it('stays fast when quotation openers are never closed', () => {
    expect(proseDirection(`${'«'.repeat(50000)} سلام`)).toBe('rtl')
  })
})
