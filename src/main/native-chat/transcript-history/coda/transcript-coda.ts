// Coda persists chat content in its SQLite store (~/.coda/coda.db), not in the
// session JSONs the AI Vault scanner reads (those keep title/cwd only). The chat
// view therefore reads the store read-only, inside the foreign SQLite reader
// worker, so WAL rebuilds and row decoding never block the main thread.

import { join } from 'node:path'
import { homedir } from 'node:os'
import {
  readCodaNativeChatTranscriptFull as readFullInWorker,
  readCodaNativeChatTranscriptTail as readTailInWorker
} from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { ReadTranscriptResult } from '../../transcript-reader'

/** The store path coda writes; CODA_HOME relocates the whole home. */
export function codaTranscriptDatabasePath(): string {
  return join(process.env.CODA_HOME?.trim() || join(homedir(), '.coda'), 'coda.db')
}

/** Read one coda session's messages, oldest first, as chat rows. */
export async function readCodaNativeChatTranscriptFull(
  sessionId: string,
  signal?: AbortSignal
): Promise<ReadTranscriptResult> {
  signal?.throwIfAborted()
  const result = await readFullInWorker(codaTranscriptDatabasePath(), sessionId)
  if ('error' in result && result.error !== undefined) {
    return {
      error: result.error,
      ...('notFound' in result && result.notFound ? { notFound: true as const } : {})
    }
  }
  return result
}

/** Read the newest `limit` messages of one coda session, oldest first. */
export async function readCodaNativeChatTranscriptTail(
  args: { sessionId: string; limit: number; beforeOffset?: number },
  signal?: AbortSignal
): Promise<
  | { messages: NativeChatMessage[]; hasMore: boolean; beforeOffset: number }
  | { error: string; notFound?: true }
> {
  signal?.throwIfAborted()
  const result = await readTailInWorker(
    codaTranscriptDatabasePath(),
    args.sessionId,
    args.limit,
    args.beforeOffset
  )
  // The worker carries failure flags beside the empty page; consumers test
  // 'messages' first, so failures must be returned error-only to stay visible.
  if (result.error !== undefined) {
    return { error: result.error, ...(result.notFound ? { notFound: true as const } : {}) }
  }
  if (result.notFound) {
    return { error: 'Transcript unavailable', notFound: true }
  }
  return result
}
