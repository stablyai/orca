import { createReadStream, createWriteStream } from 'node:fs'
import { link, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  ChatExportPage,
  ChatExportRequest
} from '../../shared/agent-conversations/chat-export-contract'
import { chatExportMarkdownEntries, chatExportMarkdownHeader } from './chat-export-markdown'

type ChatExportResult = {
  path: string
  entries: number
  sessionId: string
  cleanupWarning?: string
}

/** Publish only a complete export, without replacing an existing destination. */
export async function writeChatExport(
  readPage: (request: ChatExportRequest) => Promise<ChatExportPage>,
  id: string,
  destination: string
): Promise<ChatExportResult> {
  const temporary = await mkdtemp(join(dirname(destination), '.orca-chat-export-'))
  let published: ChatExportResult
  try {
    let page = await readPage({ id })
    const { snapshot, metadata } = page
    const header = chatExportMarkdownHeader(metadata, Date.now())
    let pages = 0
    let entries = 0
    for (;;) {
      if (
        page.snapshot.sessionId !== snapshot.sessionId ||
        page.snapshot.head.epoch !== snapshot.head.epoch ||
        page.snapshot.head.sequence !== snapshot.head.sequence
      ) {
        throw new Error('The chat changed during export. No file was published.')
      }
      await writeFile(join(temporary, String(pages++)), chatExportMarkdownEntries(page.entries), {
        flag: 'wx',
        mode: 0o600
      })
      entries += page.entries.length
      if (!page.nextCursor) {
        break
      }
      const before = page.nextCursor
      page = await readPage({ id, snapshot, before })
      if (page.nextCursor && page.nextCursor.sequence >= before.sequence) {
        throw new Error('The host did not advance the export cursor. No file was published.')
      }
    }
    const completed = join(temporary, 'complete.md')
    async function* chunks() {
      yield header
      for (let index = pages - 1; index >= 0; index--) {
        yield* createReadStream(join(temporary, String(index)))
      }
    }
    await pipeline(
      Readable.from(chunks()),
      createWriteStream(completed, { flags: 'wx', mode: 0o600 })
    )
    const checked = await readPage({ id, snapshot, checkOnly: true })
    if (
      checked.snapshot.sessionId !== snapshot.sessionId ||
      checked.snapshot.head.epoch !== snapshot.head.epoch ||
      checked.snapshot.head.sequence !== snapshot.head.sequence
    ) {
      throw new Error('The chat changed during export. No file was published.')
    }
    try {
      await link(completed, destination)
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error && typeof error.code === 'string'
          ? error.code
          : undefined
      if (code && ['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code)) {
        throw Object.assign(
          new Error(
            `The output filesystem could not publish the archive with an exclusive hard link (${code}). Check directory permissions or choose a filesystem with hard-link support. No file was published.`,
            { cause: error }
          ),
          { code }
        )
      }
      throw error
    }
    published = { path: destination, entries, sessionId: snapshot.sessionId }
  } catch (error) {
    try {
      await rm(temporary, { recursive: true, force: true })
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Chat export failed, and its private temporary files could not be removed. Remove ${temporary}.`
      )
    }
    throw error
  }
  try {
    await rm(temporary, { recursive: true, force: true })
  } catch {
    published.cleanupWarning = `The archive was published, but its private temporary files could not be removed. Remove ${temporary} after checking the archive.`
  }
  return published
}
