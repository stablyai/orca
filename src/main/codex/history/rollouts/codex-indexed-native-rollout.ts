import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { readIndexedCodexThreadRolloutPath } from '../index/codex-state-db'
import { readCodexRolloutSessionMetaId } from './codex-rollout-session-meta'
import { needsWslHostResolution } from '../../../native-chat/transcript-discovery/host-readable-transcript-path'
import { admitTranscriptPath } from '../../../native-chat/transcript-discovery/transcript-path-admission'

/** Validate and return the actual filesystem target selected by this native account's index. */
export async function findIndexedNativeCodexRollout(
  root: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  if (!isAbsolute(root) || isWslUncPath(root) || needsWslHostResolution(root)) {
    return null
  }
  try {
    const indexed = readIndexedCodexThreadRolloutPath(dirname(root), sessionId)
    if (!indexed || !isAbsolute(indexed) || isWslUncPath(indexed) || needsWslHostResolution(indexed)) {
      return null
    }
    // Resolve before lexical normalization: symlink/.. can name a different filesystem target.
    const [canonicalRoot, actualTarget] = await Promise.all([realpath(root), realpath(indexed)])
    const admitted = await admitTranscriptPath(canonicalRoot, actualTarget)
    if (!admitted || !(await stat(admitted.path)).isFile()) {
      return null
    }
    signal?.throwIfAborted()
    const id = await readCodexRolloutSessionMetaId(admitted.path, signal)
    signal?.throwIfAborted()
    return id === sessionId ? admitted.path : null
  } catch {
    signal?.throwIfAborted()
    return null
  }
}
