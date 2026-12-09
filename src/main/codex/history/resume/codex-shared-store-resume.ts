import { mkdir, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  plainWins,
  rolloutTwinPath
} from '../rollouts/codex-rollout-compressed-twin'
import {
  assertMatchingExistingCodexRollout,
  copyCodexRolloutWithoutOverwrite
} from '../rollouts/codex-rollout-copy'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { holdThreadLockFolders, WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'
import { codexDatedRolloutRelativePath } from './codex-session-resume-home'
import type { VerifiedCodexResumeSource } from './codex-session-resume-preparation'

type PreviousStoreRollout = { path: string; relativePath: string; threadId: string }

const samePath = (a: string, b: string): boolean =>
  normalizeRuntimePathForComparison(a) === normalizeRuntimePathForComparison(b)

async function realpathIfPresent(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Missing aliases can only match the recorded thread and dated path in the known previous store. */
export async function resolvePreviousSharedCodexRollout(
  source: VerifiedCodexResumeSource,
  previousStoreHome: string,
  missingAliasThreadId?: string
): Promise<PreviousStoreRollout | null> {
  const relativePath = codexDatedRolloutRelativePath(
    join(source.homePath, 'sessions'),
    source.transcriptPath
  )
  const rollout = relativePath && parseCodexRolloutThreadId(relativePath)
  if (!relativePath || !rollout) {
    return null
  }
  const sourceEntry = await lstatIfPresent(source.transcriptPath)
  if (sourceEntry && !sourceEntry.isFile()) {
    return null
  }
  const sourcePath = sourceEntry ? await realpathIfPresent(source.transcriptPath) : null
  if (!sourcePath && rollout.threadId !== missingAliasThreadId?.toLowerCase()) {
    return null
  }
  const previousSessions = await realpathIfPresent(join(previousStoreHome, 'sessions'))
  if (!previousSessions) {
    return null
  }
  const candidates = sourcePath ? [relativePath] : [relativePath, rolloutTwinPath(relativePath)]
  for (const candidate of candidates) {
    const path = join(previousSessions, candidate)
    if (
      (!sourcePath || samePath(sourcePath, path)) &&
      (await lstatIfPresent(path))?.isFile() &&
      samePath(path, await realpath(path))
    ) {
      return { path, relativePath: candidate, threadId: rollout.threadId }
    }
  }
  return null
}

/** Copy only the requested rollout so its two stores can evolve independently. */
export async function copyPreviousSharedCodexRollout(
  previous: PreviousStoreRollout,
  previousStoreHome: string,
  targetHome: string
): Promise<void> {
  const target = join(targetHome, 'sessions', previous.relativePath)
  const locks = join(previousStoreHome, WRITER_LOCKS)
  await mkdir(locks, { recursive: true })
  const hold = await holdThreadLockFolders([locks], undefined, [previous.threadId])
  try {
    if (
      !hold ||
      (await lstatIfPresent(join(locks, `${previous.threadId}.lock`))) ||
      !hold.stillHeld()
    ) {
      throw new Error(
        'The previous Codex history store is busy. Close the thread and retry resume.'
      )
    }
    const result = await linkCodexRolloutUnlessHeld(previous.path, async () => {
      const existing = await lstatIfPresent(target)
      const twin = await lstatIfPresent(rolloutTwinPath(target))
      if (twin) {
        const source = await lstatIfPresent(previous.path)
        const sourceIsCompressed = previous.path.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
        if (!source?.isFile() || !twin.isFile() || (existing && !sourceIsCompressed)) {
          throw new Error(
            'Orca found conflicting copies of this rollout in the Codex history stores.'
          )
        }
        if (existing) {
          await assertMatchingExistingCodexRollout(previous.path, target)
        }
        const twinWins = sourceIsCompressed ? plainWins(twin, source) : !plainWins(source, twin)
        if (!twinWins) {
          throw new Error(
            'This rollout is newer in the previous Codex history store. Resume it there to keep all turns.'
          )
        }
        return 'existing'
      }
      if (existing) {
        await assertMatchingExistingCodexRollout(previous.path, target)
        return 'existing'
      }
      await mkdir(dirname(target), { recursive: true })
      const copy = await copyCodexRolloutWithoutOverwrite(previous.path, target, hold.stillHeld)
      if (copy === 'existing') {
        await assertMatchingExistingCodexRollout(previous.path, target)
      }
      return copy
    })
    if (result === 'held' || result === 'refused' || !hold.stillHeld()) {
      throw new Error(
        'Orca could not safely copy this Codex rollout into the current history store.'
      )
    }
  } finally {
    await hold?.release()
  }
}
