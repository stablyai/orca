import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { resolveFolder } from './google-drive-files'

function folderPages(pages: Record<string, unknown>[]): GoogleApi {
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  return {
    email: 'owner@example.test',
    find: async () => null,
    get: async (_service, url, read) => {
      const page = pages.shift()
      if (page && !new URL(url).searchParams.get('fields')?.includes('nextPageToken')) {
        delete page.nextPageToken
      }
      const parsed = read(page)
      if (parsed === null) {
        throw new Error('Unreadable Drive search response')
      }
      return parsed
    },
    send: unexpected,
    bytes: unexpected
  }
}

it('searches past an empty page and stops at the first page with a match', async () => {
  const api = folderPages([
    { files: [], nextPageToken: 'second' },
    { files: [{ id: 'found', name: 'Reports' }], nextPageToken: 'third' },
    { files: [{ id: 'other', name: 'Reports' }] }
  ])
  await expect(resolveFolder(api, 'Reports', 'search')).resolves.toEqual({
    id: 'found',
    name: 'Reports'
  })
})

it('reports an incomplete search when empty pages repeat a token', async () => {
  const api = folderPages([
    { files: [], nextPageToken: 'second' },
    { files: [], nextPageToken: 'second' }
  ])
  await expect(resolveFolder(api, 'Reports', 'search')).rejects.toThrow(/incomplete folder search/)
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
