import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  hostCodexSessionsDirs,
  resolveSessionFilePath
} from '../../../native-chat/session-file-resolver'
import { COMPRESSED_ROLLOUT_SUFFIX, plainWins } from './codex-rollout-compressed-twin'

/**
 * One Codex home's rollout of a thread: the plain form, else the one Codex compressed. The legacy
 * shared home keeps copies of rollouts that live elsewhere, so only a plain copy counts there.
 */
export async function findCodexStoreRollout(
  sessionsDir: string,
  threadId: string,
  options: {
    strictErrors?: boolean
    assertCurrent?: () => void
    signal?: AbortSignal
    singleHome?: boolean
  } = {}
): Promise<string | null> {
  const { signal } = options
  const found = await resolveSessionFilePath(
    'codex',
    threadId,
    {
      codexSessionsDirs: [sessionsDir],
      assertCurrent: options.assertCurrent,
      strictErrors: options.strictErrors,
      includeCompressedCodex: !isLegacySharedCodexHome(dirname(sessionsDir))
    },
    signal
  )
  if (options.singleHome || !found?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    return found
  }
  // Codex compresses without checking for hard links, so a home a chat moved out of can hold a
  // frozen `.zst` while the home it moved to keeps appending to the plain form. Only a tie-break,
  // so an unreadable unrelated home never refuses the store's own rollout.
  signal?.throwIfAborted()
  options.assertCurrent?.()
  const plain = await resolveSessionFilePath(
    'codex',
    threadId,
    {
      codexSessionsDirs: hostCodexSessionsDirs().filter((dir) => dir !== sessionsDir),
      assertCurrent: options.assertCurrent
    },
    signal
  )
  if (!plain) {
    return found
  }
  signal?.throwIfAborted()
  options.assertCurrent?.()
  const [plainStats, compressedStats] = await Promise.all(
    [plain, found].map((path) => {
      const pending = stat(path, { bigint: true })
      return (signal ? waitForPromiseWithSignal(pending, signal) : pending).catch(() => {
        signal?.throwIfAborted()
        return null
      })
    })
  )
  return plainStats && compressedStats && plainWins(plainStats, compressedStats) ? null : found
}
