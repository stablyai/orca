import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { link, rename } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { lstatIfPresent, sameFile } from '../bridges/codex-legacy-session-copy-name-ops'
import { sourceStartsWithCopy } from '../bridges/codex-legacy-session-copy-prefix'
import {
  distinctFolders,
  isCopyIdle,
  threadIdsOf
} from '../bridges/codex-legacy-session-copy-writer-locks'
import { linkCodexRolloutUnlessHeld } from '../rollouts/codex-rollout-deletion-guard'
import { removeStagedCopy, stageRolloutCopy } from '../rollouts/codex-rollout-staged-copy'
import { holdThreadLockFolders, WRITER_LOCKS } from '../shared-store/codex-thread-writer-locks'

type RefreshShortHistoryBaseArgs = {
  sourceHome: string
  sourcePath: string
  targetHome: string
  targetPath: string
  target: BigIntStats
  requiredBytes: number
  checkNamed?: () => Promise<void>
}

async function unchanged(path: string, before: BigIntStats): Promise<boolean> {
  const now = await lstatIfPresent(path).catch(() => null)
  return (
    !!now?.isFile() &&
    sameFile(now, before) &&
    now.size === before.size &&
    now.mtimeNs === before.mtimeNs &&
    now.ctimeNs === before.ctimeNs
  )
}

async function homesIdleWithoutCompressedTwin(
  args: Pick<RefreshShortHistoryBaseArgs, 'sourceHome' | 'sourcePath' | 'targetHome' | 'targetPath'>
): Promise<boolean> {
  const relativePath = basename(args.targetPath)
  return (
    (await isCopyIdle({ managedHome: args.sourceHome, relativePath })) &&
    (await isCopyIdle({ managedHome: args.targetHome, relativePath })) &&
    !(await lstatIfPresent(`${args.targetPath}.zst`)) &&
    !(await lstatIfPresent(`${args.sourcePath}.zst`))
  )
}

async function stageVerifiedSnapshot(
  stage: string,
  sourcePath: string,
  source: BigIntStats
): Promise<BigIntStats | null> {
  await stageRolloutCopy(source, sourcePath, stage)
  const staged = await lstatIfPresent(stage)
  return staged?.isFile() &&
    staged.size === source.size &&
    (await sourceStartsWithCopy(stage, sourcePath, staged))
    ? staged
    : null
}

/**
 * Replaces an existing shorter parent rollout in one rename when every byte of the target is a
 * strict prefix of the idle source. Missing parents retain the hardlink-only policy.
 */
export async function refreshShortHistoryBase(args: RefreshShortHistoryBaseArgs): Promise<void> {
  const { sourceHome, sourcePath, targetHome, targetPath, target, requiredBytes, checkNamed } = args
  const source = await lstatIfPresent(sourcePath).catch(() => null)
  if (
    !source?.isFile() ||
    !target.isFile() ||
    !target.size ||
    target.size >= requiredBytes ||
    source.size < requiredBytes ||
    target.nlink !== 1n ||
    !source.ino ||
    !target.ino ||
    source.mtimeNs < target.mtimeNs ||
    (target.mode & 0o200n) === 0n ||
    sourcePath.endsWith('.zst') ||
    !(await homesIdleWithoutCompressedTwin(args).catch(() => false)) ||
    !(await sourceStartsWithCopy(targetPath, sourcePath, target).catch(() => false))
  ) {
    return
  }
  const shared = source.dev === target.dev
  const stage = join(dirname(targetPath), `.orca-parent-${randomUUID()}.tmp`)
  let staged: BigIntStats | null = null
  let cleanup = false
  try {
    if (!shared) {
      cleanup = true
      staged = await stageVerifiedSnapshot(stage, sourcePath, source).catch(() => null)
      if (!staged) {
        return
      }
    }
    await checkNamed?.()
    const locks = await distinctFolders([
      join(sourceHome, WRITER_LOCKS),
      join(targetHome, WRITER_LOCKS)
    ])
    await linkCodexRolloutUnlessHeld(sourcePath, async () => {
      const hold = await holdThreadLockFolders(locks, undefined, threadIdsOf(basename(targetPath)))
      if (!hold) {
        return
      }
      try {
        if (
          !(await homesIdleWithoutCompressedTwin(args)) ||
          !(await unchanged(sourcePath, source)) ||
          !(await unchanged(targetPath, target)) ||
          (staged && !(await unchanged(stage, staged))) ||
          !hold.stillHeld()
        ) {
          return
        }
        if (shared) {
          cleanup = true
          await link(sourcePath, stage)
          if (!hold.stillHeld()) {
            return
          }
        }
        await rename(stage, targetPath)
        cleanup = false
      } finally {
        await hold.release()
      }
    }).catch(() => undefined)
  } finally {
    if (cleanup) {
      await removeStagedCopy(stage).catch(() => undefined)
    }
  }
}
