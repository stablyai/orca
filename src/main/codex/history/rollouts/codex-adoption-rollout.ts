import { stat } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { readCodexGoneRunRolloutFromWorker } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { readCodexRolloutBytes } from '../../../native-chat/transcript-history/codex/codex-rollout-history-stream'
import { splitTranscriptStreamLines } from '../../../native-chat/transcript-streaming/transcript-stream-lines'
import { physicalLocalCodexGoneRunPath } from '../../structured/threads/codex-gone-run-rollout'
import { parseCodexRolloutThreadId } from './codex-rollout-thread-id'

// A logical thread's original filename still matches after Codex moves its head to a new segment.
export async function resolveCodexAdoptionRollout(
  store: string,
  threadId: string,
  fallback: string,
  sqliteHome: string | null
): Promise<string> {
  const home = dirname(store)
  const id = threadId.toLowerCase()
  if (isLegacySharedCodexHome(home) || parseCodexRolloutThreadId(fallback)?.segmentId !== id) {
    return fallback
  }
  const result = await readCodexGoneRunRolloutFromWorker(home, sqliteHome, threadId).catch(
    () => null
  )
  if (result?.status !== 'found') {
    return fallback
  }
  const head = parseCodexRolloutThreadId(result.suffix)
  if (head?.threadId !== id || head.segmentId === id) {
    return fallback
  }
  const root = await physicalLocalCodexGoneRunPath(store)
  for (const suffix of [result.suffix, `${result.suffix}.zst`]) {
    let path: string
    try {
      path = await physicalLocalCodexGoneRunPath(join(root, suffix), undefined, root)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      throw error
    }
    if (relative(root, path).split(sep).join('/') !== suffix || !(await stat(path)).isFile()) {
      return fallback
    }
    const lines = splitTranscriptStreamLines(readCodexRolloutBytes(path), 16 * 1024 * 1024)
    for await (const { line } of lines) {
      if (line.trim()) {
        const record = parseJsonObject(line)
        const meta = record?.type === 'session_meta' ? asRecord(record.payload) : null
        return meta?.id === threadId ? path : fallback
      }
    }
    return fallback
  }
  return fallback
}
