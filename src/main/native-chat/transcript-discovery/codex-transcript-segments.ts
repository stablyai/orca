import { basename, dirname } from 'node:path'
import { codexPhysicalRolloutId } from '../transcript-history/codex/codex-rollout-history-source'
import { admitTranscriptPath } from './transcript-path-admission'
import { canonicalCodexGoneRunThreadId } from '../../codex/structured/threads/codex-gone-run-rollout'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { readCodexRolloutLineage } from '../../codex/history/rollouts/codex-rollout-session-meta'
import { parseSshTranscriptPath } from '../transcript-filesystem/ssh-transcript-path'
import { findHostSessionFile } from './session-file-host-lookup'

export type CodexTranscriptSegment = {
  filePath: string
  /** Bytes between this file's start and the start of the file being read; 0 for that file. */
  shift: number
  endOffset?: number
}

/** Earlier files of the same thread, newest first, each cut where the next one took over. */
export async function* codexSegmentsBefore(
  from: CodexTranscriptSegment,
  signal?: AbortSignal
): AsyncGenerator<CodexTranscriptSegment & { endOffset: number }> {
  const seen = new Set([from.filePath])
  let current = from
  for (;;) {
    const previous = await previousCodexSegment(current, signal)
    if (!previous || seen.has(previous.filePath)) {
      return
    }
    seen.add(previous.filePath)
    yield previous
    current = previous
  }
}

async function previousCodexSegment(from: CodexTranscriptSegment, signal?: AbortSignal) {
  const { filePath } = from
  if (!localStore(filePath) || !codexPhysicalRolloutId(filePath)) {
    return null
  }
  const lineage = await readCodexRolloutLineage(filePath, signal)
  if (!lineage?.base) {
    return null
  }
  const { rolloutId, endOffset } = lineage.base
  const shift = from.shift + endOffset
  if (!Number.isSafeInteger(shift) || !canonicalCodexGoneRunThreadId(rolloutId)) {
    return null
  }
  const previous = await findCodexSegment(
    filePath,
    lineage.threadId,
    (path) => codexPhysicalRolloutId(path) === rolloutId,
    signal
  )
  return previous ? { filePath: previous, shift, endOffset } : null
}

/** Re-resolve cursors in this account, even when its SQLite index has moved or disappeared. */
export async function findCodexSegment(
  filePath: string,
  threadId: string,
  matches: (path: string) => boolean,
  signal?: AbortSignal
) {
  const root = localStore(filePath)
  if (!root) {
    return null
  }
  const candidate = await findHostSessionFile('codex', root, threadId, {
    signal,
    includeCompressed: true,
    codexFileMatch: matches
  })
  if (!candidate || !(await admitTranscriptPath(root, candidate))) {
    return null
  }
  // A logical fork may name another thread's physical file.
  return (await readCodexRolloutLineage(candidate, signal))?.threadId === threadId.toLowerCase()
    ? candidate
    : null
}

function localStore(filePath: string) {
  // Continuations are only followed in this machine's `sessions/YYYY/MM/DD` stores.
  const root = dirname(dirname(dirname(dirname(filePath))))
  if (isWslUncPath(filePath) || parseSshTranscriptPath(filePath) || basename(root) !== 'sessions') {
    return null
  }
  return root
}
