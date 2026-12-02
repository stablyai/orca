import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import {
  hostCodexSessionsDirs,
  resolveSessionFilePath
} from '../../../native-chat/session-file-resolver'
import { COMPRESSED_ROLLOUT_SUFFIX, plainWins } from './codex-rollout-compressed-twin'
import { findIndexedNativeCodexRollout } from './codex-indexed-native-rollout'

/**
 * One Codex home's rollout of a thread: the plain form, else the one Codex compressed. The legacy
 * shared home keeps copies of rollouts that live elsewhere, so only a plain copy counts there.
 */
export async function findCodexStoreRollout(
  sessionsDir: string,
  threadId: string,
  options: {
    strictErrors?: boolean
    indexedLaunchEnv?: NodeJS.ProcessEnv
    signal?: AbortSignal
  } = {}
): Promise<string | null> {
  const includeCompressed = !isLegacySharedCodexHome(dirname(sessionsDir))
  if (options.indexedLaunchEnv) {
    const selected = await findIndexedNativeCodexRollout(sessionsDir, threadId, {
      includeCompressed,
      launchEnv: options.indexedLaunchEnv,
      signal: options.signal
    })
    if (selected) {
      return selected
    }
  }
  const found = await resolveSessionFilePath(
    'codex',
    threadId,
    {
      codexSessionsDirs: [sessionsDir],
      strictErrors: options.strictErrors,
      includeCompressedCodex: includeCompressed
    },
    options.signal
  )
  if (!found?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    return found
  }
  // Codex compresses without checking for hard links, so a home a chat moved out of can hold a
  // frozen `.zst` while the home it moved to keeps appending to the plain form. Only a tie-break,
  // so an unreadable unrelated home never refuses the store's own rollout.
  const plain = await resolveSessionFilePath(
    'codex',
    threadId,
    { codexSessionsDirs: hostCodexSessionsDirs().filter((dir) => dir !== sessionsDir) },
    options.signal
  )
  if (!plain) {
    return found
  }
  const [plainStats, compressedStats] = await Promise.all(
    [plain, found].map((path) => stat(path, { bigint: true }).catch(() => null))
  )
  options.signal?.throwIfAborted()
  return plainStats && compressedStats && plainWins(plainStats, compressedStats) ? null : found
}
