import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import {
  hostCodexSessionsDirs,
  resolveSessionFilePath
} from '../../../native-chat/session-file-resolver'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  plainWins,
  rolloutTwinPath
} from './codex-rollout-compressed-twin'
import { findIndexedNativeCodexRollout } from './codex-indexed-native-rollout'
import { admitTranscriptPath } from '../../../native-chat/transcript-discovery/transcript-path-admission'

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
    workspaceCwd?: string
    signal?: AbortSignal
  } = {}
): Promise<string | null> {
  const includeCompressed = !isLegacySharedCodexHome(dirname(sessionsDir))
  const indexed = options.indexedLaunchEnv
    ? await findIndexedNativeCodexRollout(sessionsDir, threadId, {
        includeCompressed,
        launchEnv: options.indexedLaunchEnv,
        workspaceCwd: options.workspaceCwd,
        signal: options.signal
      })
    : null
  const found =
    indexed?.path ??
    (await resolveSessionFilePath(
      'codex',
      threadId,
      {
        codexSessionsDirs: [sessionsDir],
        strictErrors: options.strictErrors,
        includeCompressedCodex: includeCompressed
      },
      options.signal
    ))
  if (!found?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    return found
  }
  // Codex compresses without checking for hard links, so a home a chat moved out of can hold a
  // frozen `.zst` while the home it moved to keeps appending to the plain form. Only a tie-break,
  // so an unreadable unrelated home never refuses the store's own rollout.
  const otherHomes = hostCodexSessionsDirs().filter((dir) => dir !== sessionsDir)
  if (indexed) {
    const compressedStats = await stat(found, { bigint: true }).catch(() => null)
    options.signal?.throwIfAborted()
    if (!compressedStats?.isFile()) {
      return found
    }
    // Account copies preserve the physical rollout's relative name, including a continuation ID.
    const relativeTwin = rolloutTwinPath(indexed.relativePath)
    for (const root of otherHomes) {
      const twin = await admitTranscriptPath(root, join(root, relativeTwin)).catch(() => null)
      const stats =
        twin &&
        twin.path !== rolloutTwinPath(found) &&
        basename(twin.path) === basename(relativeTwin)
          ? await stat(twin.path, { bigint: true }).catch(() => null)
          : null
      options.signal?.throwIfAborted()
      if (stats?.isFile() && plainWins(stats, compressedStats)) {
        return null
      }
    }
    return found
  }
  const plain = await resolveSessionFilePath(
    'codex',
    threadId,
    { codexSessionsDirs: otherHomes },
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
