import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readDrive } from './google-drive-read'

const id = 'drive-text-encoding-fixture'

function apiWithFile(bytes: Buffer, mimeType = 'text/plain'): GoogleApi {
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) => read({ id, name: 'report.txt', mimeType }),
    bytes: async () => bytes,
    get: async () => {
      throw new Error('Unexpected GET')
    },
    send: async () => {
      throw new Error('Unexpected write')
    }
  }
}

it('reads BOM-marked text in its declared byte order', async () => {
  const expected = 'Report 中文 😀\nTotal\t42\n'
  const utf16le = Buffer.from(`\ufeff${expected}`, 'utf16le')
  const files = [
    utf16le,
    Buffer.from(utf16le).swap16(),
    Buffer.from(`\ufeff${expected}`),
    Buffer.from(expected)
  ]
  for (const bytes of files) {
    const read = await readDrive(apiWithFile(bytes), { ref: id })
    expect(read.text).toEqual(expected)
  }
})

it('reads declared CSV bytes without guessing a code page for unlabelled prices', async () => {
  const csv = Buffer.from('Köln,½,¢', 'latin1')
  const declared = apiWithFile(csv, 'text/csv; charset="windows-1252"')
  expect((await readDrive(declared, { ref: id })).text).toBe('Köln,½,¢')

  const unknown = await readDrive(apiWithFile(csv, 'text/csv'), { ref: id })
  expect(unknown.text).toBe('K�ln,�,�')
  expect(unknown.source).toContain('--download')

  const truncated = apiWithFile(Buffer.from('93fa967b82', 'hex'), 'text/csv; charset=Shift_JIS')
  const partial = await readDrive(truncated, { ref: id })
  expect(partial.text).toBe('日本�')
  expect(partial.source).toContain('--download')

  const literal = await readDrive(apiWithFile(Buffer.from('�')), { ref: id })
  expect(literal.source).toBe('text/plain')
})

it('does not mistake a UTF-32 signature for UTF-16 text', async () => {
  for (const bytes of ['fffe000041000000', '0000feff00000041']) {
    await expect(readDrive(apiWithFile(Buffer.from(bytes, 'hex')), { ref: id })).rejects.toThrow(
      'UTF-32'
    )
  }
})
