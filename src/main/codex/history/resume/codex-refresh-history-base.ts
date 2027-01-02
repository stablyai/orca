import { randomUUID } from 'node:crypto'
import { link, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { isUnchangedCopy } from '../bridges/codex-legacy-session-copy'
import { legacyCopyLocks } from '../bridges/codex-legacy-session-copy-lock-holder'
import { sourceStartsWithCopy } from '../bridges/codex-legacy-session-copy-prefix'
import {
  distinctFolders,
  isCopyIdle,
  keepsThreadLocks,
  threadIdsOf
} from '../bridges/codex-legacy-session-copy-writer-locks'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import { removeStagedCopy, stageRolloutCopy } from '../rollouts/codex-rollout-staged-copy'
import { WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'

/** Replaces a base too short for its fork, only while idle and an exact prefix of the source. */
export async function refreshShortHistoryBase(args: {
  sourceHome: string
  sourcePath: string
  targetHome: string
  targetPath: string
  requiredBytes: number
  checkNamed?: () => Promise<void>
}): Promise<void> {
  const { sourceHome, sourcePath, targetHome, targetPath, requiredBytes } = args
  const target = await lstatIfPresent(targetPath)
  if (!target || target.size >= requiredBytes) {
    return
  }
  const source = await lstatIfPresent(sourcePath)
  if (
    !source?.isFile() ||
    source.size < requiredBytes ||
    !(await keepsThreadLocks(sourceHome)) ||
    !(await keepsThreadLocks(targetHome)) ||
    !(await sourceStartsWithCopy(targetPath, sourcePath, target))
  ) {
    return
  }
  const stage = join(dirname(targetPath), `.orca-parent-${randomUUID()}.tmp`)
  try {
    await link(sourcePath, stage).catch(() => stageRolloutCopy(source, sourcePath, stage))
    const locks = await distinctFolders([
      join(targetHome, WRITER_LOCKS),
      join(sourceHome, WRITER_LOCKS)
    ])
    await linkCodexRolloutUnlessHeld(sourcePath, () =>
      legacyCopyLocks.whileUnlocked(locks, threadIdsOf(targetPath), async () => {
        await args.checkNamed?.()
        const [targetNow, sourceNow] = await Promise.all([
          lstatIfPresent(targetPath),
          lstatIfPresent(sourcePath)
        ])
        if (
          targetNow &&
          sourceNow &&
          isUnchangedCopy(targetNow, target) &&
          isUnchangedCopy(sourceNow, source) &&
          (await isCopyIdle({ managedHome: sourceHome, relativePath: sourcePath }))
        ) {
          await rename(stage, targetPath)
        }
      })
    )
  } finally {
    // The Codex about to start needs the coordination this hold keeps.
    await legacyCopyLocks.releaseIfIdle()
    await removeStagedCopy(stage)
  }
}
