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
})
