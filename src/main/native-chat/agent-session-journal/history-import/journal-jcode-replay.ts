import { readFile, stat } from 'node:fs/promises'
import { arrayValue, asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../../shared/text/trimmed-string'

export const JCODE_IMPORT_TOO_LARGE = 'The saved conversation is too large to import.'
export const JCODE_JOURNAL_CORRUPT = 'The saved conversation journal is corrupt.'

export type JcodeJournalMerge = { ok: true; messages: unknown[] } | { ok: false; error: string }

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

/** Jcode journals message appends beside the snapshot, so a terminal's latest turn can live only
 *  in the journal. Apply those appends once each, in order. */
export async function mergeJcodeJournalMessages(
  snapshotPath: string,
  snapshotMessages: unknown[],
  retainedBytes: number,
  signal: AbortSignal | undefined
): Promise<JcodeJournalMerge> {
  const journalPath = snapshotPath.replace(/\.json$/, '.journal.jsonl')
  let journal: string
  try {
    const info = await stat(journalPath)
    if (!info.isFile()) {
      return { ok: true, messages: snapshotMessages }
    }
    if (info.size > retainedBytes) {
      return { ok: false, error: JCODE_IMPORT_TOO_LARGE }
    }
    journal = await readFile(journalPath, 'utf8')
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return { ok: true, messages: snapshotMessages }
    }
    throw error
  }
  const messages = [...snapshotMessages]
  const known = new Set(
    snapshotMessages
      .map((message) => extractString(asRecord(message)?.id))
      .filter((messageId): messageId is string => messageId !== null)
  )
  const lines = journal.split('\n')
  for (const [lineIndex, line] of lines.entries()) {
    signal?.throwIfAborted()
    if (!line.trim()) {
      continue
    }
    let entry: Record<string, unknown> | null
    try {
      entry = asRecord(JSON.parse(line))
    } catch {
      // A crash can leave the final write without its newline. Anything else is corruption,
      // and skipping it would return a conversation with a silent hole.
      if (lineIndex === lines.length - 1) {
        continue
      }
      return { ok: false, error: JCODE_JOURNAL_CORRUPT }
    }
    for (const appended of arrayValue(entry?.append_messages)) {
      const message = asRecord(appended)
      const messageId = extractString(message?.id)
      if (!message || (messageId && known.has(messageId))) {
        continue
      }
      if (messageId) {
        known.add(messageId)
      }
      messages.push(message)
    }
  }
  return { ok: true, messages }
}
