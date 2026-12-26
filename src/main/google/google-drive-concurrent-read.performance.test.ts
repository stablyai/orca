// Perf contract for #50594: overlapping reads of one Drive file version share a single download,
// and a failed download is not kept.
import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readDrive } from './google-drive-read'

const id = 'concurrent-drive-read-fixture'

function apiWithDownload(bytes: GoogleApi['bytes']): GoogleApi {
  return {
    email: 'owner@example.test',
    find: async (_service, _url, read) =>
      read({ id, name: 'a.txt', mimeType: 'text/plain', modifiedTime: '2026-01-01T00:00:00Z' }),
    bytes,
    get: async () => {
      throw new Error('Unexpected GET')
    },
    send: async () => {
      throw new Error('Unexpected write')
    }
  }
}

it('shares one download between overlapping reads and retries after a failure', async () => {
  const refused = apiWithDownload(async () => {
    throw new Error('refused')
  })
  await expect(readDrive(refused, { ref: id })).rejects.toThrow('refused')

  const download = Promise.withResolvers<Uint8Array>()
  let downloads = 0
  const api = apiWithDownload(() => {
    downloads++
    return download.promise
  })
  const reads = Promise.all([readDrive(api, { ref: id }), readDrive(api, { ref: id, offset: 4 })])
  await setImmediate()
  download.resolve(Buffer.from('The saved file.'))

  expect((await reads).map((read) => read.text)).toEqual(['The saved file.', 'saved file.'])
  expect(downloads).toBe(1)
})
