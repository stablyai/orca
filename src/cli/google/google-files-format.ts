// How `orca drive|docs|sheets` print their answers: Orca's own lines plain, every file name and
// every text someone else wrote fenced as content, and the whole answer capped.
import type {
  DocsComment,
  DocsReadView,
  DocsWriteView,
  DriveFileSummary,
  DriveListView,
  DriveReadView,
  DriveWriteView,
  SheetsReadView,
  SheetsWriteView
} from '../../shared/google/google-files-types'
import { sheetTable, splitA1 } from '../../shared/google/sheets-a1'
import { inlineUntrusted, untrustedContent } from '../../shared/quoted-text-fence'
import { isSafeDisplayText } from '../../shared/text/display-text-safety'
import { formatFileSize } from '../../shared/text/format-bytes'
import { capToolOutput } from '../../shared/tool-output-limits'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import {
  accountFlag,
  cliFlagArgument,
  cliPositionalArgument,
  formatWhenWithYear,
  pageFlags
} from './google-read-format'

const KINDS: Record<string, string> = {
  'application/vnd.google-apps.document': 'Doc',
  'application/vnd.google-apps.spreadsheet': 'Sheet',
  'application/vnd.google-apps.presentation': 'Slides',
  'application/vnd.google-apps.folder': 'folder',
  'application/pdf': 'PDF'
}

const kind = (mimeType: string) => KINDS[mimeType] ?? mimeType.replace(/^application\/(vnd\.)?/, '')

function fileLine(file: DriveFileSummary): string {
  return [
    file.id,
    inlineUntrusted(file.name, 120),
    kind(file.mimeType),
    ...(file.modifiedAt !== undefined ? [`modified ${formatWhenWithYear(file.modifiedAt)}`] : []),
    ...(file.size !== undefined ? [formatFileSize(file.size)] : []),
    ...(file.owner ? [`owner ${inlineUntrusted(file.owner, 120)}`] : [])
  ].join(' · ')
}

/** Orca's line for a file: only what Orca made (its id, kind, link), never its name. */
const orcaFileLine = (file: DriveFileSummary) =>
  [file.id, kind(file.mimeType), ...(file.link ? [file.link] : [])].join(' · ')

/** Names as Google has them, fenced: a file name or title is anyone's text. */
const names = (lines: string[]) => untrustedContent('names as Google has them', lines.join('\n'))

export function formatDriveList(
  view: DriveListView,
  more: string,
  limit?: number,
  serverFlag?: string
): string {
  const incomplete = view.incompleteSearch
    ? ['[Orca: Google did not search every drive; some files may be missing.]']
    : []
  if (view.files.length === 0) {
    return [
      `No files${view.folder ? ` in folder ${view.folder.id}` : ''} for ${view.account}.`,
      ...incomplete
    ].join('\n')
  }
  return [
    capToolOutput(
      [
        `${view.files.length} file${view.files.length === 1 ? '' : 's'}${view.folder ? ` in folder ${view.folder.id}` : ''} for ${view.account}; \`${resolveInvokedCliCommand()} drive read <id>\` opens one.`,
        untrustedContent('files as Drive lists them', view.files.map(fileLine).join('\n'))
      ].join('\n'),
      'Pass --limit for fewer.'
    ),
    ...incomplete,
    ...(view.nextPageToken
      ? [`Next page: ${more} ${pageFlags(view.nextPageToken, view.account, limit, serverFlag)}`]
      : [])
  ].join('\n')
}

const partLine = (part: { from: number; to: number; of: number } | undefined) =>
  part ? [`[Orca: characters ${part.from}–${part.to} of ${part.of}]`] : []

export function formatDriveRead(view: DriveReadView, serverFlag?: string): string {
  const about = [
    `Name: ${view.file.name}`,
    ...(view.file.owner ? [`Owner: ${view.file.owner}`] : []),
    ...(view.file.modifiedAt !== undefined
      ? [`Modified: ${formatWhenWithYear(view.file.modifiedAt)}`]
      : [])
  ]
  return [
    capToolOutput(
      [
        `${orcaFileLine(view.file)} (${view.source})`,
        untrustedContent('the file', [...about, '', view.text || '(no text)'].join('\n'))
      ].join('\n'),
      'Read on with --offset.'
    ),
    ...partLine(view.part),
    ...(view.nextOffset !== undefined
      ? [
          `More: ${resolveInvokedCliCommand()} drive read ${cliPositionalArgument('ref', view.ref || view.file.id)} --offset ${view.nextOffset}${accountFlag(view.account, serverFlag)}`
        ]
      : [])
  ].join('\n')
}

export function formatDriveWrite(view: DriveWriteView): string {
  return [
    `${view.done}${view.folder ? ` into folder ${view.folder.id}` : ''}: ${orcaFileLine(view.file)}`,
    names([`Name: ${view.file.name}`, ...(view.folder ? [`Folder: ${view.folder.name}`] : [])])
  ].join('\n')
}

function commentBlock(comment: DocsComment, index: number): string {
  return untrustedContent(
    `comment ${index + 1}`,
    [
      `By: ${comment.author}`,
      ...(comment.quote ? [`On: "${comment.quote}"`] : []),
      '',
      comment.text,
      ...comment.replies.map((reply) => `\nReply by ${reply.author}:\n${reply.text}`)
    ].join('\n')
  )
}

export function formatDocsRead(view: DocsReadView, serverFlag?: string): string {
  const hidden = view.part && view.part.from > 0 ? 0 : view.openComments - view.comments.length
  const atLeast = view.moreComments ? '+' : ''
  const commentLines =
    view.part && view.part.from > 0
      ? []
      : view.openComments === 0 && !view.moreComments
        ? ['[Orca: no open comments]']
        : [
            `[Orca: ${view.openComments}${atLeast} open comment${view.openComments === 1 && !atLeast ? '' : 's'}]`,
            ...view.comments.map(commentBlock),
            ...(hidden > 0
              ? [`[Orca: ${hidden}${atLeast} more not shown; they are in the doc]`]
              : [])
          ]
  return [
    capToolOutput(
      [
        `${view.id} · ${view.link}`,
        ...(view.text || !view.linkText
          ? [
              untrustedContent(
                'the doc',
                [`Title: ${view.title}`, '', view.text || '(empty)'].join('\n')
              )
            ]
          : []),
        ...(view.linkText
          ? [untrustedContent('link targets for reference only', view.linkText)]
          : []),
        view.suggestions
          ? `[Orca: ${view.suggestions} pending suggestion${view.suggestions === 1 ? '' : 's'}, shown as [+added+] and [-removed-]]`
          : '[Orca: no pending suggestions]',
        ...commentLines
      ].join('\n'),
      'Read on with --offset.'
    ),
    ...partLine(view.part),
    ...(view.nextOffset !== undefined
      ? [
          `More: ${resolveInvokedCliCommand()} docs read ${cliPositionalArgument('ref', view.id)} --offset ${view.nextOffset}${accountFlag(view.account, serverFlag)}`
        ]
      : [])
  ].join('\n')
}

export function formatDocsWrite(view: DocsWriteView): string {
  return [
    `${view.done}${view.folder ? ` in folder ${view.folder.id}` : ''}: ${view.id} · ${view.link}`,
    names([`Title: ${view.title}`, ...(view.folder ? [`Folder: ${view.folder.name}`] : [])])
  ].join('\n')
}

export function formatSheetsRead(view: SheetsReadView, serverFlag?: string): string {
  const about = [
    `Title: ${view.title}`,
    `Tabs: ${view.tabs.map((entry) => `${entry.title} (${entry.rows}×${entry.columns})`).join(', ')}`,
    `Cells: ${view.range}`,
    ''
  ]
  return [
    capToolOutput(
      [
        `${view.id} · ${view.link}`,
        untrustedContent(
          'the spreadsheet',
          [
            ...about,
            view.values.length ? sheetTable(view.values, view.origin) : '(no values)'
          ].join('\n')
        )
      ].join('\n'),
      'Read a smaller --range.'
    ),
    ...moreRowsLines(view, serverFlag)
  ].join('\n')
}

function moreRowsLines(view: SheetsReadView, serverFlag?: string): string[] {
  if (!view.nextRange) {
    return []
  }
  const tab = splitA1(view.range).tab
  // Why: a tab name is the sheet owner's text, and POSIX quoting keeps a line break or bidi override
  // raw, which would end or reorder this line outside the fence; such a name gets no pasteable command.
  if (tab && !isSafeDisplayText(tab)) {
    return [
      `More rows: --range ${view.nextRange} of this tab; its name holds characters that cannot be printed safely, so pass it with --tab.`
    ]
  }
  const tabFlag = tab ? ` ${cliFlagArgument('tab', tab)}` : ''
  return [
    `More rows: ${resolveInvokedCliCommand()} sheets read ${cliPositionalArgument('ref', view.id)}${tabFlag} --range ${quoteCliCommandArgument(view.nextRange)}${accountFlag(view.account, serverFlag)}`
  ]
}

export function formatSheetsWrite(view: SheetsWriteView): string {
  return [
    `${view.done}: ${view.id} · ${view.link}`,
    names([
      `Title: ${view.title}`,
      ...(view.ranges.length ? [`Cells: ${view.ranges.join(', ')}`] : [])
    ])
  ].join('\n')
}
