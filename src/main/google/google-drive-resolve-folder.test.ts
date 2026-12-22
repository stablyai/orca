import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { resolveFolder } from './google-drive-files'

function folderPages(pages: Record<string, unknown>[]): GoogleApi {
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  return {
    email: 'owner@example.test',
    find: async () => null,
    get: async (_service, _url, read) => {
      const parsed = read(pages.shift())
      if (parsed === null) {
        throw new Error('Unreadable Drive search response')
      }
      return parsed
    },
    send: unexpected,
    bytes: unexpected
  }
}

it('falls back to folder-name lookup when a 19+ char folder name is not a Drive ID', async () => {
  const api = folderPages([
    { files: [{ id: '1RealFolderId00000000001', name: '2026-01-Engineering' }] }
  ])
  await expect(resolveFolder(api, '2026-01-Engineering')).resolves.toEqual({
    id: '1RealFolderId00000000001',
    name: '2026-01-Engineering'
  })
})

it('refuses a destination when a partial result hides another folder with the same name', async () => {
  const files = [{ id: 'first', name: 'Reports' }]
  const duplicate = folderPages([
    { files, nextPageToken: 'second' },
    { files: [], nextPageToken: 'third' },
    { files: [{ id: 'other', name: 'Reports' }] }
  ])
  await expect(resolveFolder(duplicate, 'Reports')).rejects.toBeInstanceOf(GoogleToolError)
  const partial = folderPages([{ files, incompleteSearch: true }])
  await expect(resolveFolder(partial, 'Reports')).rejects.toBeInstanceOf(GoogleToolError)
})
