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
  if (isWslUncPath(home) || parseCodexRolloutThreadId(fallback)?.threadId !== id.toLowerCase()) {
    return fallback
  }
  const status = await readCodexStateDbBackfillStatusOffMain(home)
  if (status.kind !== 'complete' && status.kind !== 'not-tracked' && status.kind !== 'incomplete') {
    return fallback
  }
  const thread = await readCodexStateThreadInfoFromWorker(status.stateDbPath, id)
  if (!thread.ok || !thread.rolloutPath) {
    return fallback
  }
  const root = join(home, 'sessions')
  const candidate = thread.rolloutPath
  if (
    !isAbsolute(candidate) ||
    isWslUncPath(candidate) ||
    !isDescendantOrEqualExact(toNamespacedPath(candidate), toNamespacedPath(root))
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
    return fallback
  }
  if (
    !(await isDescendantOrEqualAsync(target, await realpath(root))) ||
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
    if (record?.type === 'session_meta' && asRecord(record.payload)?.id === id) {
      return target
    }
    break
  }
  throw new Error('The indexed conversation header does not match its identity.')
}
