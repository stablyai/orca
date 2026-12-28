import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { escapeWindowsDeviceName } from '../../shared/browser/downloads/browser-download-filename'
import { splitSlackHtmlReply } from '../../shared/connectors/slack-html-reply'
import { htmlStartTagEnd } from '../../shared/text/html-start-tag-end'
import { decodeHtmlEntities } from '../../shared/text/html-entities'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { LocalFile } from '../slack/slack-action-files'

// A quoted attribute may contain > and title text may contain a literal <.
function pageTitle(document: string): string {
  const opening = /<title(?=[\t\n\f\r >])/i.exec(document)
  if (!opening) {
    return ''
  }
  const end = htmlStartTagEnd(document, opening.index + opening[0].length)
  if (end === -1) {
    return ''
  }
  const closing = /<\/title[\t\n\f\r ]*>/gi
  closing.lastIndex = end + 1
  const match = closing.exec(document)
  return match ? document.slice(end + 1, match.index) : ''
}

/** A page's file name from its title, never one an earlier page in the reply took. */
function htmlFileName(document: string, taken: Set<string>): string {
  const title = pageTitle(document)
  const slug = sliceAtCodeUnitLimit(
    decodeHtmlEntities(title)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, ''),
    60
  )
  // The recipient may save the attachment on Windows even if the bot runs elsewhere.
  const stem = escapeWindowsDeviceName(slug || 'page', 'win32')
  let name = `${stem}.html`
  for (let n = 2; taken.has(name); n++) {
    name = `${stem}-${n}.html`
  }
  taken.add(name)
  return name
}

/** Return null for ineligible or unstaged pages so the caller can send the original reply inline.
 *  Once posting starts, its result or error goes back to the caller. */
export async function replyWithHtmlPages<T>(
  text: string,
  stage: (files: LocalFile[]) => Promise<string[]>,
  post: (staged: string[], rest: string | undefined) => Promise<T>
): Promise<{ files: number; sent: T } | null> {
  const split = splitSlackHtmlReply(text)
  if (!split) {
    return null
  }
  const dir = await mkdtemp(join(tmpdir(), 'orca-reply-html-')).catch(() => null)
  if (!dir) {
    return null
  }
  try {
    const staged = await stagePages(dir, split.documents, stage).catch(() => null)
    return staged
      ? { files: split.documents.length, sent: await post(staged, split.text || undefined) }
      : null
  } finally {
    // Kept until posted: the host copies the pages into the chat then.
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function stagePages(
  dir: string,
  documents: string[],
  stage: (files: LocalFile[]) => Promise<string[]>
): Promise<string[]> {
  const files: LocalFile[] = []
  const taken = new Set<string>()
  for (const document of documents) {
    const name = htmlFileName(document, taken)
    // A folder each: a case-insensitive disk can fold two distinct page names into one file.
    const folder = join(dir, `${files.length}`)
    await mkdir(folder)
    const path = join(folder, name)
    await writeFile(path, document)
    files.push({ path, name, size: Buffer.byteLength(document) })
  }
  return stage(files)
}
