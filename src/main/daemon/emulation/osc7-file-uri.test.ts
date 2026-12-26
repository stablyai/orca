import { describe, expect, it } from 'vitest'
import { parseFileUriPath } from './osc7-file-uri'

describe('parseFileUriPath', () => {
  it('keeps a raw backslash in a POSIX folder name', () => {
    expect(parseFileUriPath('file://host/tmp/reports\\2026', { pathFlavor: 'posix' })).toBe(
      '/tmp/reports\\2026'
    )
  })

  it('decodes an encoded backslash and still normalizes Windows separator backslashes', () => {
    expect(parseFileUriPath('file://host/tmp/a%5Cb', { pathFlavor: 'posix' })).toBe('/tmp/a\\b')
    expect(parseFileUriPath('file://host/C:\\Users\\me', { pathFlavor: 'win32' })).toBe(
      'C:/Users/me'
    )
  })
})
