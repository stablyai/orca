import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { resolveFolder } from './google-drive-files'

it('falls back to folder-name lookup when a 19+ char folder name is not a Drive ID', async () => {
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'owner@example.test',
    find: async () => null,
    get: async (_service, _url, read) => {
      const parsed = read({
        files: [{ id: '1RealFolderId00000000001', name: '2026-01-Engineering' }]
      })
      if (parsed === null) {
        throw new Error('Unreadable Drive search response')
      }
      return parsed
    },
    send: unexpected,
    bytes: unexpected
  }

  await expect(resolveFolder(api, '2026-01-Engineering')).resolves.toEqual({
    id: '1RealFolderId00000000001',
    name: '2026-01-Engineering'
  })
})
