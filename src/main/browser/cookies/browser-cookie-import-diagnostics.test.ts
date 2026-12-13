import { describe, expect, it } from 'vitest'
import { summarizeCookieImportError } from './browser-cookie-import-diagnostics'

describe('summarizeCookieImportError', () => {
  it('never ends the summary on half of an emoji cut at the summary cap', () => {
    expect(summarizeCookieImportError(new Error(`${'a'.repeat(179)}🟢 tail`))).toBe('a'.repeat(179))
  })

  it('never exceeds the summary cap when a space follows a full-length prefix', () => {
    expect(summarizeCookieImportError(new Error(`${'a'.repeat(180)} tail`))).toBe('a'.repeat(180))
  })

  it('never ends the summary on half of an emoji cut at the scan cap', () => {
    expect(summarizeCookieImportError(new Error(`a${' '.repeat(510)}🟢zzz`))).toBe('a')
  })
})
