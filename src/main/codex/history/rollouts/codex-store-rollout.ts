import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../../../shared/open-directory'
import { isLegacySharedCodexHome } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { readCodexGoneRunRolloutFromWorker } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  hostCodexSessionsDirs,
  resolveSessionFilePath
} from '../../../native-chat/session-file-resolver'
import { codexArchivedDirForSessionsDir } from '../../../ai-vault/scanners/codex/session-scanner-codex-paths'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  plainWins,
  preferPlainRolloutTwin
} from './codex-rollout-compressed-twin'
import { parseCodexRolloutThreadId } from './codex-rollout-thread-id'

type CodexStoreRolloutOptions = { strictErrors?: boolean; assertCurrent?: () => void }

/**
 * The thread's current physical rollout: Codex keeps the logical thread id when it starts a new
 * segment, so the state index names it and the thread-named file is only the fallback.
 */
export async function findCodexThreadRollout(
  sessionsDir: string,
  threadId: string,
  options: CodexStoreRolloutOptions & { launchEnv: NodeJS.ProcessEnv }
): Promise<string | null> {
  const { launchEnv, ...lookup } = options
  const indexed = await readCodexGoneRunRolloutFromWorker(
    dirname(sessionsDir),
    launchEnv.CODEX_SQLITE_HOME ?? null,
    threadId
  )
  options.assertCurrent?.()
  const rollout = indexed.status === 'found' ? parseCodexRolloutThreadId(indexed.suffix) : null
  const segment =
    rollout && rollout.segmentId !== rollout.threadId
      ? await findCodexStoreRollout(sessionsDir, rollout.segmentId, lookup)
      : null
  return (
    segment ??
    (await findCodexStoreRollout(sessionsDir, threadId, lookup)) ??
    findCodexArchivedRollout(sessionsDir, threadId, lookup)
  )
}

/** Codex archives a thread's segments together; its current one has the newest name. */
async function findCodexArchivedRollout(
  sessionsDir: string,
  threadId: string,
  { strictErrors, assertCurrent }: CodexStoreRolloutOptions
): Promise<string | null> {
  assertCurrent?.()
  const archivedDir = codexArchivedDirForSessionsDir(sessionsDir)
  const wantedId = threadId.toLowerCase()
  const includeCompressed = !isLegacySharedCodexHome(dirname(sessionsDir))
  let newest = ''
  try {
    // Streamed so a large archive cannot stall the main process.
    for await (const entry of await openDirectory(archivedDir, { bufferSize: 1024 })) {
      if (
        entry.name > newest &&
        entry.name.toLowerCase().includes(wantedId) &&
        entry.isFile() &&
        (includeCompressed || !entry.name.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) &&
        parseCodexRolloutThreadId(entry.name)?.threadId === wantedId
      ) {
        newest = entry.name
      }
    }
  } catch (error) {
    if (strictErrors && !isDefinitiveAbsence(error)) {
      throw error
    }
    return null
  }
  assertCurrent?.()
  if (!newest) {
    return null
  }
  const path = join(archivedDir, newest)
  return includeCompressed ? preferPlainRolloutTwin(path) : path
}

/**
 * One Codex home's rollout of a thread: the plain form, else the one Codex compressed. The legacy
 * shared home keeps copies of rollouts that live elsewhere, so only a plain copy counts there.
 */
export async function findCodexStoreRollout(
  sessionsDir: string,
  threadId: string,
  options: CodexStoreRolloutOptions = {}
): Promise<string | null> {
  const found = await resolveSessionFilePath('codex', threadId, {
    codexSessionsDirs: [sessionsDir],
    assertCurrent: options.assertCurrent,
    strictErrors: options.strictErrors,
    includeCompressedCodex: !isLegacySharedCodexHome(dirname(sessionsDir))
  })
  if (!found?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    return found
  }
  // Codex compresses without checking for hard links, so a home a chat moved out of can hold a
  // frozen `.zst` while the home it moved to keeps appending to the plain form. Only a tie-break,
  // so an unreadable unrelated home never refuses the store's own rollout.
  options.assertCurrent?.()
  const plain = await resolveSessionFilePath('codex', threadId, {
    codexSessionsDirs: hostCodexSessionsDirs().filter((dir) => dir !== sessionsDir),
    assertCurrent: options.assertCurrent
  })
  if (!plain) {
    return found
  }
  options.assertCurrent?.()
  const [plainStats, compressedStats] = await Promise.all(
    [plain, found].map((path) => stat(path, { bigint: true }).catch(() => null))
  )
  return plainStats && compressedStats && plainWins(plainStats, compressedStats) ? null : found
}
