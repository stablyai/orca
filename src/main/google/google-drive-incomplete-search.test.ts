import { expect, it } from 'vitest'
import { formatDriveList } from '../../cli/google/google-files-format'
import type { GoogleApi } from './google-api-client'
import { searchDrive } from './google-drive'

it('keeps Drive search incompleteness visible in RPC results and empty or populated CLI pages', async () => {
  const warning = '[Orca: Google did not search every drive; some files may be missing.]'
  for (const incompleteSearch of [true, false, undefined]) {
    for (const populated of [false, true]) {
      for (const inFolder of [false, true]) {
        const requests: URL[] = []
        const api: GoogleApi = {
          email: 'reader@example.com',
          get: async (_service, path, read) => {
            requests.push(new URL(path))
            const result = read({
              files: populated
                ? [{ id: 'file-1234567890123456', name: 'Report', mimeType: 'application/pdf' }]
                : [],
              ...(incompleteSearch === undefined ? {} : { incompleteSearch }),
              ...(populated ? { nextPageToken: 'next-page' } : {})
            })
            if (result === null) {
              throw new Error('Unexpected Drive response')
            }
            return result
          },
          find: async () => {
            throw new Error('Unexpected metadata lookup')
          },
          send: async () => {
            throw new Error('Unexpected Drive write')
          },
          bytes: async () => {
            throw new Error('Unexpected download')
          }
        }
        const view = await searchDrive(api, {
          ...(inFolder ? { in: 'root' } : { query: 'Report' }),
          pageToken: 'previous-page'
        })
        const rpc: Record<string, unknown> = JSON.parse(JSON.stringify(view))
        expect(rpc.incompleteSearch).toBe(incompleteSearch === true ? true : undefined)
        expect(requests).toHaveLength(1)
        expect(requests[0]?.searchParams.get('fields')?.split(',')).toContain('incompleteSearch')
        expect(requests[0]?.searchParams.get('corpora')).toBe('allDrives')
        expect(requests[0]?.searchParams.get('pageToken')).toBe('previous-page')
        expect(view.account).toBe('reader@example.com')
        const output = formatDriveList(
          view,
          inFolder ? 'orca drive list root' : 'orca drive search Report'
        )
        if (incompleteSearch) {
          expect(output).toContain(warning)
          if (!populated) {
            expect(output).toContain('No files returned')
          }
        } else {
          expect(output).not.toContain(warning)
        }
        if (populated) {
          expect(view.files[0]?.id).toBe('file-1234567890123456')
          expect(output).toContain('Report')
          expect(output).toContain('--page next-page')
        }
        expect(view.folder?.id).toBe(inFolder ? 'root' : undefined)
      }
    }
  }
})
