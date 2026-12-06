import { lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { isRolloutTwinKeptFromStore } from '../rollouts/codex-rollout-compressed-twin'
import { copyCodexRolloutWithoutOverwrite } from '../rollouts/codex-rollout-copy'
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
  const path = join(previousSessions, relativePath)
  if (
    (sourcePath && !samePath(sourcePath, path)) ||
    !(await lstatIfPresent(path))?.isFile() ||
    !samePath(path, await realpath(path))
  ) {
    return null
  }
  return { path, relativePath, threadId: rollout.threadId }
}

/** Copy only the requested rollout so its two stores can evolve independently. */
export async function copyPreviousSharedCodexRollout(
  previous: PreviousStoreRollout,
  previousStoreHome: string,
  targetHome: string
): Promise<void> {
  const target = join(targetHome, 'sessions', previous.relativePath)
  const existing = await lstatIfPresent(target)
  if (existing?.isFile() || (await isRolloutTwinKeptFromStore(previous.path, target))) {
    return
  }
  if (existing) {
    throw new Error('The destination for this Codex rollout is not a regular file.')
  }
  const locks = join(previousStoreHome, WRITER_LOCKS)
  const hold = (await lstatIfPresent(locks))
    ? await holdThreadLockFolders([locks], undefined, [previous.threadId])
    : undefined
  try {
    if (
      hold === null ||
      (hold &&
        ((await lstatIfPresent(join(locks, `${previous.threadId}.lock`))) || !hold.stillHeld()))
    ) {
      throw new Error(
        'The previous Codex history store is busy. Close the thread and retry resume.'
      )
    }
    const result = await linkCodexRolloutUnlessHeld(previous.path, async () => {
      await mkdir(dirname(target), { recursive: true })
      await copyCodexRolloutWithoutOverwrite(previous.path, target)
    })
    if (result === 'held' || !(await lstat(target)).isFile()) {
      throw new Error(
        'Orca could not safely copy this Codex rollout into the current history store.'
      )
    }
  } finally {
    await hold?.release()
  }
}
