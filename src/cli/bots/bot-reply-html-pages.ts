import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { splitSlackHtmlReply } from '../../shared/connectors/slack-html-reply'
import { decodeHtmlEntities } from '../../shared/text/html-entities'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { LocalFile } from '../slack/slack-action-files'

/** A page's file name from its title, never one an earlier page in the reply took. */
function htmlFileName(document: string, taken: Set<string>): string {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(document)?.[1] ?? ''
  const slug = sliceAtCodeUnitLimit(
    decodeHtmlEntities(title)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, ''),
    60
  )
  const stem = slug || 'page'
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
  const staged = await stagePages(split.documents, stage).catch(() => null)
  return staged
    ? { files: split.documents.length, sent: await post(staged, split.text || undefined) }
    : null
}

async function stagePages(
  documents: string[],
  stage: (files: LocalFile[]) => Promise<string[]>
): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-reply-html-'))
  try {
    const files: LocalFile[] = []
    const taken = new Set<string>()
    for (const document of documents) {
      const name = htmlFileName(document, taken)
      // Indexed: a case-insensitive disk can fold two distinct page names into one file.
      const path = join(dir, `${files.length}.html`)
      await writeFile(path, document)
      files.push({ path, name, size: Buffer.byteLength(document) })
    }
    return await stage(files)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
