import { describe, expect, it } from 'vitest'
import { createSecretOutputRedactor } from './secret-output-redaction'

describe('createSecretOutputRedactor', () => {
  it('masks a value split across chunks and keeps the text around it', () => {
    const redactor = createSecretOutputRedactor('NPM_TOKEN', 'tok-123456')
    const out = [
      redactor.write(Buffer.from('auth=tok-12')),
      redactor.write(Buffer.from('3456 ok tok')),
      redactor.end()
    ].join('')

    expect(out).toBe('auth=[redacted:NPM_TOKEN] ok tok')
  })

  it('masks a value that starts like the mask ends so the mask cannot rebuild it', () => {
    const redactor = createSecretOutputRedactor('TOKEN', ']abc')
    const out = [
      redactor.write(Buffer.from('x]ab')),
      redactor.write(Buffer.from('cabc')),
      redactor.end()
    ].join('')

    expect(out).toBe('x***abc')
  })

  it('masks overlapping occurrences whole', () => {
    const redactor = createSecretOutputRedactor('RUN', 'aaaa')
    const out = [redactor.write(Buffer.from(`x${'a'.repeat(7)}`)), redactor.end()].join('')

    expect(out).toBe('x[redacted:RUN]')
  })

  it('masks occurrences that overlap across chunks whole', () => {
    for (const [value, chunks] of [
      ['aaaa', ['aaaa', 'aaa']],
      ['abcXYZabc', ['abcXYZabc', 'XYZabc']]
    ] as const) {
      const redactor = createSecretOutputRedactor('RUN', value)
      const out = [...chunks.map((chunk) => redactor.write(Buffer.from(chunk))), redactor.end()]
      expect(out.join('')).toBe('[redacted:RUN]')
    }
  })
})
