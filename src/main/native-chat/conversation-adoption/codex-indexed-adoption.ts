import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, toNamespacedPath } from 'node:path'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { readCodexStateDbBackfillStatusOffMain } from '../../codex/history/index/codex-state-db-off-main'
import { parseCodexRolloutThreadId } from '../../codex/history/rollouts/codex-rollout-thread-id'
import { readCodexStateThreadInfoFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  isDescendantOrEqualAsync,
  isDescendantOrEqualExact,
  isENOENT
} from '../../filesystem/local-file-io/filesystem-path-containment'
import { readCodexRolloutBytes } from '../transcript-history/codex/codex-rollout-history-stream'
import { splitTranscriptStreamLines } from '../transcript-streaming/transcript-stream-lines'

export async function indexedCodexAdoptionPath(home: string, id: string, fallback: string) {
  const original = { transcriptPath: fallback, hasParent: false }
  if (isWslUncPath(home) || parseCodexRolloutThreadId(fallback)?.threadId !== id.toLowerCase()) {
    return original
  }
  const status = await readCodexStateDbBackfillStatusOffMain(home)
  if (status.kind !== 'complete' && status.kind !== 'not-tracked' && status.kind !== 'incomplete') {
    return original
  }
  const thread = await readCodexStateThreadInfoFromWorker(status.stateDbPath, id)
  if (!thread.ok || !thread.rolloutPath) {
    return original
  }
  const root = join(home, 'sessions')
  const canonicalRoot = await realpath(root)
  const candidate = thread.rolloutPath
  if (
    !isAbsolute(candidate) ||
    isWslUncPath(candidate) ||
    ![root, canonicalRoot].some((store) =>
      isDescendantOrEqualExact(toNamespacedPath(candidate), toNamespacedPath(store))
    )
  ) {
    throw new Error('The indexed conversation is outside its account storage.')
  }
  const target = await realpath(candidate).catch((error: unknown) => {
    if (isENOENT(error)) {
      return null
    }
    throw error
  })
  if (!target) {
    return original
  }
  if (
    !(await isDescendantOrEqualAsync(target, canonicalRoot)) ||
    parseCodexRolloutThreadId(target)?.threadId !== id.toLowerCase() ||
    !(await stat(target)).isFile()
  ) {
    throw new Error('The indexed conversation does not match its account or identity.')
  }
  const bytes = readCodexRolloutBytes(target)
  for await (const { line } of splitTranscriptStreamLines(bytes, 16 * 1024 * 1024)) {
    if (!line.trim()) {
      continue
    }
    const record = parseJsonObject(line)
    const metadata = record?.type === 'session_meta' ? asRecord(record.payload) : null
    if (metadata?.id === id) {
      return { transcriptPath: target, hasParent: metadata.history_base != null }
    }
    break
  }
  throw new Error('The indexed conversation header does not match its identity.')
}
