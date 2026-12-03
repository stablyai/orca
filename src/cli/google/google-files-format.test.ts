import { expect, it } from 'vitest'
import { formatDocsRead, formatDriveList } from './google-files-format'

const view = {
  account: 'ada@acme.dev',
  id: 'document-1234567890',
  title: 'Plan',
  link: 'https://docs.google.com/document/d/document-1234567890/edit',
  text: 'Body',
  suggestions: 0,
  comments: [{ author: 'Reviewer', text: 'Check the total', replies: [] }]
}

it('marks a comment count Orca stopped paging as a lower bound', () => {
  expect(formatDocsRead({ ...view, openComments: 1, moreComments: true })).toContain(
    '[Orca: 1+ open comments]'
  )
  const capped = formatDocsRead({ ...view, openComments: 3, moreComments: true })
  expect(capped).toContain('[Orca: 2+ more not shown; they are in the doc]')
  const empty = formatDocsRead({ ...view, comments: [], openComments: 0, moreComments: true })
  expect(empty).toContain('[Orca: 0+ open comments]')
  expect(empty).not.toContain('more not shown')
})

it('lists a file just under a megabyte in MB, not as 1024 KB', () => {
  const sizeOf = (size: number) =>
    formatDriveList(
      {
        account: 'ada@acme.dev',
        files: [{ id: 'file-1', name: 'export.bin', mimeType: 'application/pdf', size }]
      },
      'orca drive list'
    )
  expect(sizeOf(1023 * 1024)).toContain(' · 1023 KB')
  expect(sizeOf(1024 * 1024 - 1)).toContain(' · 1.0 MB')
  expect(sizeOf(1024 * 1024)).toContain(' · 1.0 MB')
})

it('keeps the next-page line when a Drive page came back empty', () => {
  const list = (nextPageToken?: string) =>
    formatDriveList(
      {
        account: 'ada@acme.dev',
        folder: { id: 'root', name: 'My Drive' },
        files: [],
        nextPageToken
      },
      'orca drive list root'
    )
  expect(list('d2').split('\n')).toEqual([
    'No files on this page in folder root for ada@acme.dev.',
    'Next page: orca drive list root --page d2'
  ])
  expect(list()).toBe('No files in folder root for ada@acme.dev.')
})
