// `orca drive read`: any Drive file as text where Orca can make it (Docs as Markdown, Sheets tab by
// tab, Slides as text, PDFs read off the main thread), paged, or the file itself to save.
import { isUtf8 } from 'node:buffer'
import type { DriveDownload, DriveReadView } from '../../shared/google/google-files-types'
import { sheetTable, splitA1 } from '../../shared/google/sheets-a1'
import {
  decodeTextWithByteOrderMark,
  hasUtf16ByteOrderMark
} from '../../shared/text/byte-order-mark'
import { pageOfText } from '../../shared/tool-output-limits'
import { decodeLegacyGitDiffText } from '../git/source-control/diffs/git-diff-text-encoding'
import { GoogleToolError, type GoogleApi, type GoogleDownloadLimits } from './google-api-client'
import {
  DOC_TYPE,
  DRIVE,
  type DriveFile,
  type DriveRef,
  driveRef,
  EXPORTS,
  fileUrl,
  FOLDER_TYPE,
  getDriveFile,
  requireDriveRef,
  SHEET_TYPE,
  SHORTCUT_TYPE,
  SLIDES_TYPE,
  summarize
} from './google-drive-files'
import { cachedFileText } from './google-drive-text-cache'
import { pdfTextViaWorker } from './google-pdf-text-client'
import { readAllTabs } from './google-sheets'

// Google's own cap on an export; read here, only the text's pages go back.
const DRIVE_READ_MAX_BYTES = 10 * 1024 * 1024
const TEXT_TYPES = /^(text\/|application\/(json|xml|x-yaml|yaml|javascript|x-sh|sql))/
// RFC 6839 suffixes allow generic text reading, including vendor JSON and SVG/RSS XML.
const STRUCTURED_TEXT_TYPES = /^[^/\s;]+\/[^/\s;]+\+(json|xml)(?:\s*;|$)/i

function exportUrl(id: string, type: string): string {
  const url = new URL(`${DRIVE}/files/${encodeURIComponent(id)}/export`)
  url.searchParams.set('mimeType', type)
  return url.toString()
}

function mediaUrl(id: string): string {
  const url = fileUrl(id)
  url.searchParams.set('alt', 'media')
  return url.toString()
}

/** The file whose content `ref` names: for a shortcut, its target, one hop as Drive resolves it. */
async function contentFile(
  api: GoogleApi,
  ref: DriveRef
): Promise<{ file: DriveFile; ref: DriveRef }> {
  const file = await getDriveFile(api, ref.id, ref.headers)
  const targetId = file.mimeType === SHORTCUT_TYPE ? file.shortcutDetails?.targetId : undefined
  if (!targetId) {
    return { file, ref }
  }
  const target = driveRef(targetId, file.shortcutDetails?.targetResourceKey)
  return { file: await getDriveFile(api, target.id, target.headers), ref: target }
}

// Tables of names score 40 to 49 in their own encoding, and unread they are damaged for certain.
const TABLE_GUESS_CONFIDENCE = 40

/** Plain-text uploads keep their original bytes: a BOM declares their Unicode encoding, and text that
 *  isn't valid UTF-8, such as a CSV Excel saved on Windows, is read in the encoding it looks like. */
async function decodeFileText(data: Buffer): Promise<string> {
  const text =
    (await decodeLegacyGitDiffText(data, {}, TABLE_GUESS_CONFIDENCE)) ??
    decodeTextWithByteOrderMark(data)
  if (text === undefined) {
    throw new GoogleToolError(
      'This text file uses UTF-32. Save it with --download, or convert it to UTF-8 to read it here.'
    )
  }
  return text
}

async function fileText(
  api: GoogleApi,
  file: DriveFile,
  { link, headers }: DriveRef
): Promise<{ text: string; source: string }> {
  const bytes = async (url: string) => ({
    data: Buffer.from(await api.bytes('drive', url, { maxBytes: DRIVE_READ_MAX_BYTES, headers }))
  })
  if (file.mimeType === DOC_TYPE) {
    const { data } = await bytes(exportUrl(file.id, 'text/markdown'))
    return { text: data.toString('utf8'), source: 'Doc as Markdown' }
  }
  if (file.mimeType === SHEET_TYPE) {
    const sheet = await readAllTabs(api, file.id)
    const text = sheet.tabs
      .map((tab) => {
        const origin = splitA1(tab.range)
        return `## ${tab.title}\n${tab.values.length ? sheetTable(tab.values, origin) : '(empty)'}`
      })
      .join('\n\n')
    return {
      text,
      source: `spreadsheet, ${sheet.tabs.length} tab${sheet.tabs.length === 1 ? '' : 's'}`
    }
  }
  if (file.mimeType === SLIDES_TYPE) {
    const { data } = await bytes(exportUrl(file.id, 'text/plain'))
    return { text: data.toString('utf8'), source: 'slides as text' }
  }
  if (file.mimeType === 'application/pdf') {
    const { data } = await bytes(mediaUrl(file.id))
    const pdf = await pdfTextViaWorker(new Uint8Array(data)).catch(() => {
      throw new GoogleToolError(
        "Orca couldn't read text from this PDF. Save it with --download instead."
      )
    })
    return { text: pdf.text, source: `PDF text, ${pdf.pages} page${pdf.pages === 1 ? '' : 's'}` }
  }
  if (TEXT_TYPES.test(file.mimeType) || STRUCTURED_TEXT_TYPES.test(file.mimeType)) {
    const { data } = await bytes(mediaUrl(file.id))
    const text = await decodeFileText(data)
    // Valid text may hold a \ufffd of its own.
    const isDamaged = text.includes('\ufffd') && !isUtf8(data) && !hasUtf16ByteOrderMark(data)
    return {
      text,
      source: isDamaged
        ? `${file.mimeType}, with characters Orca can't read shown as \ufffd; --download saves the original`
        : file.mimeType
    }
  }
  throw new GoogleToolError(
    file.mimeType === FOLDER_TYPE
      ? 'That is a folder. `orca drive list <folder>` shows what is in it.'
      : `Orca can't show a ${file.mimeType} file as text. Save it with \`orca drive read ${link ? `"${link}"` : file.id} --download\`.`
  )
}

export async function readDrive(
  api: GoogleApi,
  args: { ref: string; offset?: number }
): Promise<DriveReadView> {
  const { file, ref } = await contentFile(api, requireDriveRef(args.ref))
  const { text, source } = await cachedFileText(
    {
      account: api.email,
      id: file.id,
      ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {})
    },
    () => fileText(api, file, ref)
  )
  const page = pageOfText(text, args.offset)
  return {
    account: api.email,
    file: summarize(file),
    ...(ref.link ? { ref: ref.link } : {}),
    source,
    text: page.text,
    ...(page.nextOffset !== undefined || (args.offset ?? 0) > 0
      ? {
          part: {
            from: page.from,
            to: page.nextOffset ?? text.length,
            of: text.length
          }
        }
      : {}),
    ...(page.nextOffset !== undefined ? { nextOffset: page.nextOffset } : {})
  }
}

export async function downloadDrive(
  api: GoogleApi,
  ref: string,
  limits?: GoogleDownloadLimits
): Promise<DriveDownload & { bytes: Buffer }> {
  const {
    file,
    ref: { headers }
  } = await contentFile(api, requireDriveRef(ref))
  const exported = EXPORTS[file.mimeType]
  if (!exported && file.mimeType.startsWith('application/vnd.google-apps.')) {
    throw new GoogleToolError(`Google can't save a ${file.mimeType} file as a download.`)
  }
  const bytes = await api.bytes(
    'drive',
    exported ? exportUrl(file.id, exported.type) : mediaUrl(file.id),
    { ...limits, headers }
  )
  const name =
    exported && !file.name.toLowerCase().endsWith(`.${exported.extension}`)
      ? `${file.name}.${exported.extension}`
      : file.name
  return {
    file: summarize(file),
    name,
    bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
}
