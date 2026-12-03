import { realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  isNativeCodexHistoryPath,
  readIndexedCodexThreadRolloutPath
} from '../index/codex-state-db'
import { readCodexRolloutSessionMetaId } from './codex-rollout-session-meta'
import { admitTranscriptPath } from '../../../native-chat/transcript-discovery/transcript-path-admission'
import { COMPRESSED_ROLLOUT_SUFFIX, rolloutTwinPath } from './codex-rollout-compressed-twin'

/** Validate and return the actual filesystem target selected by this native account's index. */
export async function findIndexedNativeCodexRollout(
  root: string,
  sessionId: string,
  options: {
    includeCompressed: boolean
    launchEnv: NodeJS.ProcessEnv
    workspaceCwd?: string
    signal?: AbortSignal
  }
): Promise<{ path: string; relativePath: string } | null> {
  const { includeCompressed, launchEnv, signal } = options
  signal?.throwIfAborted()
  if (!isNativeCodexHistoryPath(root)) {
    return null
  }
  try {
    const indexed = await readIndexedCodexThreadRolloutPath(
      dirname(root),
      sessionId,
      launchEnv,
      options.workspaceCwd,
      signal
    )
    if (!indexed || !isNativeCodexHistoryPath(indexed)) {
      return null
    }
    const plain = indexed.endsWith(COMPRESSED_ROLLOUT_SUFFIX) ? rolloutTwinPath(indexed) : indexed
    if (!plain.endsWith('.jsonl')) {
      return null
    }
    // Resolve before lexical normalization: symlink/.. can name a different filesystem target.
    const [canonicalRoot, actualTarget] = await Promise.all([
      realpath(root),
      realpath(plain).catch((error: unknown) => {
        if (!includeCompressed || !isDefinitiveAbsence(error)) {
          throw error
        }
        return realpath(rolloutTwinPath(plain))
      })
    ])
    const admitted = await admitTranscriptPath(canonicalRoot, actualTarget)
    if (
      !admitted ||
      !(
        actualTarget.endsWith('.jsonl') ||
        (includeCompressed && actualTarget.endsWith('.jsonl.zst'))
      ) ||
      !(await stat(admitted.path)).isFile()
    ) {
      return null
    }
    signal?.throwIfAborted()
    const id = await readCodexRolloutSessionMetaId(admitted.path, signal)
    signal?.throwIfAborted()
    return id === sessionId ? admitted : null
  } catch {
    signal?.throwIfAborted()
    return null
  }
}
