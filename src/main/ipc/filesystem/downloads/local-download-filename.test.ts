import { describe, expect, it } from 'vitest'
import { sanitizeLocalDownloadFilename } from './local-download-filename'

describe('sanitizeLocalDownloadFilename', () => {
  it.each(['aux.c', 'con.py', 'NUL.txt', 'com1.log', 'aux'])(
    'keeps %s where the name is an ordinary file',
    (name) => {
      expect(sanitizeLocalDownloadFilename(name, 'linux')).toBe(name)
      expect(sanitizeLocalDownloadFilename(name, 'darwin')).toBe(name)
    }
  )

  it.each(['aux.c', 'con.py', 'NUL.txt', 'com1.log', 'aux'])(
    'keeps the name and extension of %s behind an underscore on Windows',
    (name) => {
      expect(sanitizeLocalDownloadFilename(name, 'win32')).toBe(`_${name}`)
    }
  )
})
