import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { downloadDrive, readDrive } from './google-drive-read'

const id = 'drive-text-encoding-fixture'

function apiWithFile(bytes: Buffer): GoogleApi {
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) => read({ id, name: 'report.txt', mimeType: 'text/plain' }),
    bytes: async () => bytes,
    get: async () => {
      throw new Error('Unexpected GET')
    },
    send: async () => {
      throw new Error('Unexpected write')
    }
  }
}

it('reads BOM-marked text in its declared byte order without changing downloaded bytes', async () => {
  const expected = 'Report 中文 😀\nTotal\t42\n'
  const files = [
    Buffer.from(
      'fffe5200650070006f007200740020002d4e876520003dd800de0a0054006f00740061006c000900340032000a00',
      'hex'
    ),
    Buffer.from(
      'feff005200650070006f0072007400204e2d65870020d83dde00000a0054006f00740061006c000900340032000a',
      'hex'
    ),
    Buffer.from(`\ufeff${expected}`),
    Buffer.from(expected)
  ]
  const results = await Promise.all(
    files.map(async (bytes) => {
      const api = apiWithFile(bytes)
      const original = bytes.toString('base64')
      const read = await readDrive(api, { ref: id })
      const download = await downloadDrive(api, id)
      expect(download.data).toBe(original)
      return read.text
    })
  )
  expect(results).toEqual([expected, expected, expected, expected])
})

it('does not mistake a UTF-32 signature for UTF-16 text', async () => {
  for (const bytes of ['fffe000041000000', '0000feff00000041']) {
    await expect(readDrive(apiWithFile(Buffer.from(bytes, 'hex')), { ref: id })).rejects.toThrow(
      'UTF-32'
    )
  }
})
