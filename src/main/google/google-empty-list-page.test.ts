import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { searchDrive } from './google-drive'
import { searchGmail } from './google-gmail-read'
import { listCalendarEvents } from './google-calendar-read'
import { formatDriveList } from '../../cli/google/google-files-format'
import { formatCalendarList, formatGmailSearch } from '../../cli/google/google-read-format'

const now = Date.parse('2026-11-03T12:00:00Z')
const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
const api: GoogleApi = {
  email: 'owner@example.test',
  bytes: unexpected,
  send: unexpected,
  find: async (service, url, read) =>
    service === 'calendar'
      ? read({ id: 'primary', timeZone: 'UTC' })
      : url.includes('/threads/deleted')
        ? null
        : read({
            id: 'abcdef',
            messages: [{ id: '123456', threadId: 'abcdef', internalDate: String(now) }]
          }),
  get: async (service, url, read) => {
    const page = new URL(url).searchParams.get('pageToken')
    const body =
      service === 'drive'
        ? page === 'empty'
          ? { files: [] }
          : page
            ? { files: [{ id: 'file1', name: 'Report', mimeType: 'text/plain' }] }
            : { files: [], nextPageToken: 'drive2' }
        : service === 'calendar'
          ? page === 'empty'
            ? { items: [] }
            : page
              ? {
                  items: [
                    {
                      id: 'event1',
                      summary: 'Review',
                      start: { dateTime: '2026-11-03T15:00:00Z' },
                      end: { dateTime: '2026-11-03T15:30:00Z' }
                    }
                  ]
                }
              : { items: [], nextPageToken: 'calendar2' }
          : page === 'empty'
            ? { threads: [] }
            : page
              ? { threads: [{ id: 'abcdef' }] }
              : { threads: [{ id: 'deleted' }], nextPageToken: 'gmail2' }
    const answer = read(body)
    if (answer === null) {
      throw new Error('Unreadable Google response')
    }
    return answer
  }
}

it('keeps the Drive continuation after an empty API page', async () => {
  const command = 'orca drive list root --account owner@example.test'
  const first = formatDriveList(await searchDrive(api, { in: 'root' }), command)
  expect(first).toContain('No files on this page in folder root for owner@example.test.')
  expect(first.split('\n').at(-1)).toBe(`Next page: ${command} --page drive2`)
  const pageToken = /--page (\S+)/.exec(first)?.[1]
  const next = formatDriveList(await searchDrive(api, { in: 'root', pageToken }), command)
  expect(next).toContain('file1 · Report')
  expect(next).not.toContain('Next page:')
  const empty = formatDriveList(await searchDrive(api, { in: 'root', pageToken: 'empty' }), command)
  expect(empty).toBe('No files in folder root for owner@example.test.')
})

it('keeps the Calendar continuation after an empty API page', async () => {
  const args = { now, from: '2026-11-03T00:00:00Z', to: '2026-11-04T00:00:00Z' }
  const first = formatCalendarList(await listCalendarEvents(api, args))
  expect(first).toContain('No events on this page.')
  expect(first.split('\n').at(-1)).toBe(
    'Next page: orca calendar list --calendar primary --from 2026-11-03T00:00:00Z --to 2026-11-04T00:00:00Z --page calendar2 --account owner@example.test'
  )
  const pageToken = /--page (\S+)/.exec(first)?.[1]
  const next = formatCalendarList(await listCalendarEvents(api, { ...args, pageToken }))
  expect(next).toContain('calendar:primary:event:event1')
  expect(next).not.toContain('Next page:')
  const empty = formatCalendarList(await listCalendarEvents(api, { ...args, pageToken: 'empty' }))
  expect(empty.split('\n').at(-1)).toBe('No events in that window.')
})

it('keeps the Gmail continuation when every listed thread disappeared before its read', async () => {
  const first = formatGmailSearch(await searchGmail(api, { query: 'in:inbox' }), 'in:inbox')
  expect(first).toContain('No mail on this page for owner@example.test matches "in:inbox".')
  expect(first.split('\n').at(-1)).toBe(
    'Next page: orca gmail search "in:inbox" --page gmail2 --account owner@example.test'
  )
  const pageToken = /--page (\S+)/.exec(first)?.[1]
  const next = formatGmailSearch(
    await searchGmail(api, { query: 'in:inbox', pageToken }),
    'in:inbox'
  )
  expect(next).toContain('gmail:thread:abcdef')
  expect(next).not.toContain('Next page:')
  const empty = formatGmailSearch(
    await searchGmail(api, { query: 'in:inbox', pageToken: 'empty' }),
    'in:inbox'
  )
  expect(empty).toBe('No mail for owner@example.test matches "in:inbox".')
})
