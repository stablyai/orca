import { expect, it } from 'vitest'
import {
  formatDocsRead,
  formatDriveList,
  formatDriveRead,
  formatSheetsRead
} from './google-files-format'

const view = {
  account: 'ada@acme.dev',
  id: 'document-1234567890',
  title: 'Plan',
  link: 'https://docs.google.com/document/d/document-1234567890/edit',
  text: 'Body',
  suggestions: 0,
  comments: [{ author: 'Reviewer', text: 'Check the total', replies: [] }]
}

const sheetsView = {
  account: 'ada@acme.dev',
  id: 'sheet-1',
  title: 'Plan',
  link: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
  tabs: [{ title: 'Data', rows: 2, columns: 1 }],
  range: 'Data!A1:A1',
  values: [['x']],
  origin: { row: 1, column: 1 },
  nextRange: 'A2:A2'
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

it('dates Drive files with their year, since Drive answers have no Now: line', () => {
  // Mid-June noon UTC is still 2020 in every zone, so the year check does not depend on TZ.
  const file = {
    id: 'file-1',
    name: 'Report',
    mimeType: 'text/plain',
    modifiedAt: Date.parse('2020-06-15T12:00:00Z')
  }
  const when = String.raw`\w{3} \d{1,2} \w{3} 2020 \d{2}:\d{2}`
  expect(formatDriveList({ account: 'ada@acme.dev', files: [file] }, 'orca drive list')).toMatch(
    new RegExp(`Report · text/plain · modified ${when}\n`)
  )
  expect(
    formatDriveRead({ account: 'ada@acme.dev', file, source: 'plain text', text: 'Body' })
  ).toMatch(new RegExp(`\nModified: ${when}\n`))
})

it('notes an incomplete Drive search even when no files came back', () => {
  expect(
    formatDriveList(
      { account: 'ada@acme.dev', files: [], incompleteSearch: true },
      'orca drive search Report'
    )
  ).toContain('[Orca: Google did not search every drive; some files may be missing.]')
})

it('keeps the account in every continuation command', () => {
  const file = { id: 'file-1', name: 'Report', mimeType: 'text/plain' }
  expect(
    formatDriveList(
      { account: 'ada@acme.dev', files: [file], nextPageToken: 'p2' },
      'orca drive list "root"'
    )
  ).toContain('Next page: orca drive list "root" --page p2 --account ada@acme.dev')
  expect(
    formatDriveRead({
      account: 'ada@acme.dev',
      file,
      source: 'plain text',
      text: 'Body',
      nextOffset: 16000
    })
  ).toContain('More: orca drive read file-1 --offset 16000 --account ada@acme.dev')
  expect(
    formatDriveRead({
      account: 'ada@acme.dev',
      file,
      ref: 'https://drive.google.com/file/d/file-1/view?resourcekey=0-key',
      source: 'plain text',
      text: 'Body',
      nextOffset: 16000
    })
  ).toContain(
    'More: orca drive read "https://drive.google.com/file/d/file-1/view?resourcekey=0-key" --offset 16000'
  )
  expect(formatDocsRead({ ...view, openComments: 1, nextOffset: 16000 })).toContain(
    `More: orca docs read ${view.id} --offset 16000 --account ada@acme.dev`
  )
  expect(formatSheetsRead(sheetsView)).toContain(
    'More rows: orca sheets read sheet-1 --tab "Data" --range A2:A2 --account ada@acme.dev'
  )
})

it('prints the exact tab name in the sheets continuation command', () => {
  expect(formatSheetsRead({ ...sheetsView, range: "'Q4  Pipeline'!A1:A1" })).toContain(
    '--tab "Q4  Pipeline" --range A2:A2'
  )
  expect(formatSheetsRead({ ...sheetsView, range: "'O''Brien  Notes'!A1:A1" })).toContain(
    '--tab "O\'Brien  Notes" --range A2:A2'
  )
})
