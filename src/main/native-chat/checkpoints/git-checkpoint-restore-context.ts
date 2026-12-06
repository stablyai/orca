import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import type { WorktreeRootBounds } from './git-checkpoint-attributes-guard'
import { createRestoreScratchPaths } from './git-checkpoint-core-attributes-snapshot'
import {
  buildCheckpointEnv,
  checkpointLongPathsArgs,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { readLfsFilterNames } from './git-checkpoint-lfs-filters'
import type { CheckpointCoreAttributesResult } from './git-checkpoint-core-attributes'
import {
  createLiveGitAttributesTracker,
  type LiveGitAttributesTracker
} from './git-checkpoint-live-attributes'
import { toHostFsPath } from './git-checkpoint-path-containment'
import {
  resolveCheckpointCommit,
  resolveCheckpointGitCommonDir,
  resolveLocalGitCommonDir
} from './git-checkpoint-repo-probe'

export type SeededRestoreContext = {
  wslDistro: string | undefined
  longPaths: readonly string[]
  token: string
  localCommonDir: string | null
  scratch: ReturnType<typeof createRestoreScratchPaths>
  scratchEnv: NodeJS.ProcessEnv
  topLevel: string
  cwdPrefix: string
  topTarget: CheckpointGitTarget
  lfsFilters: string[]
  liveAttrsTracker: LiveGitAttributesTracker
  prevalidatedCheckpoint?: {
    commitOid: string
    checkpointCoreAttrs: CheckpointCoreAttributesResult
  }
}

async function resolveWorktreeRootBounds(ctx: SeededRestoreContext): Promise<WorktreeRootBounds> {
  const existing = ctx.liveAttrsTracker.getWorktreeRoot()
  if (existing) {
    return existing
  }
  const hostTop = toHostFsPath(ctx.topLevel, ctx.wslDistro)
  const realTopLevel = await realpath(hostTop).catch(() => path.resolve(hostTop))
  const commonDir = ctx.wslDistro
    ? await resolveCheckpointGitCommonDir(ctx.topTarget)
    : (ctx.localCommonDir ?? (await resolveCheckpointGitCommonDir(ctx.topTarget)))
  const realCommonDir = commonDir
    ? await realpath(toHostFsPath(commonDir, ctx.wslDistro)).catch(() =>
        path.resolve(toHostFsPath(commonDir, ctx.wslDistro))
      )
    : null
  return { realTopLevel, realCommonDir }
}

/** Inspect repository metadata and snapshot pre-restore live attributes before any disk mutation. */
export async function prepareSeededRestoreContext(
  target: CheckpointGitTarget,
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
): Promise<SeededRestoreContext> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const longPaths = checkpointLongPathsArgs(wslDistro)
  const token = randomUUID()
  const localCommonDir = wslDistro ? null : await resolveLocalGitCommonDir(target.cwd)
  const scratch = createRestoreScratchPaths(localCommonDir ?? target.cwd, token, wslDistro)
  try {
    const [topLevelResult, lfsFilters] = await Promise.all([
      runCheckpointGit(target, ['rev-parse', '--show-toplevel', '--show-prefix']),
      readLfsFilterNames(target)
    ])
    const [rawTopLevel = '', cwdPrefix = ''] = topLevelResult.stdout.split(/\r?\n/)
    const topLevel = rawTopLevel || target.cwd
    const topTarget: CheckpointGitTarget = {
      ...target,
      cwd: topLevel,
      ...(wslDistro ? { wslDistro } : {})
    }
    const liveAttrsTracker = createLiveGitAttributesTracker({
      topTarget,
      topLevel,
      cwdPrefix,
      wslDistro,
      localCommonDir,
      longPaths,
      lfsFilters,
      indexPath: scratch.liveAttrsIndex,
      coreAttrsPath: scratch.liveCoreAttrsPath,
      checkpointCoreAttrsPath: scratch.checkpointCoreAttrsPath,
      extraWorktreeRoots
    })
    await liveAttrsTracker.seedFromLiveIndex()
    return {
      wslDistro,
      longPaths,
      token,
      localCommonDir,
      scratch,
      scratchEnv: buildCheckpointEnv({ GIT_INDEX_FILE: scratch.tempIndex }),
      topLevel,
      cwdPrefix,
      topTarget,
      lfsFilters,
      liveAttrsTracker
    }
  } catch (error) {
    await scratch.cleanup()
    throw error
  }
}

/** Seed all submodule live-attribute snapshots, checkpoint blob checks, and guards before the superproject mutates disk. */
export async function preseedSubmoduleRestoreContexts(
  target: CheckpointGitTarget,
  parentCtx: SeededRestoreContext,
  submodules: readonly { cwd: string; required: boolean }[],
  checkpointRef: string
): Promise<Map<string, SeededRestoreContext>> {
  const seeded = new Map<string, SeededRestoreContext>()
  if (submodules.length === 0) {
    return seeded
  }
  const parentRoot = await resolveWorktreeRootBounds(parentCtx)
  try {
    for (const sub of submodules) {
      const subTarget = { ...target, cwd: sub.cwd }
      const subCtx = await prepareSeededRestoreContext(subTarget, [parentRoot])
      seeded.set(sub.cwd, subCtx)
      const subCommitOid = await resolveCheckpointCommit(subTarget, checkpointRef)
      if (subCommitOid) {
        const checkpointCoreAttrs =
          await subCtx.liveAttrsTracker.getCheckpointCoreAttributes(subCommitOid)
        subCtx.prevalidatedCheckpoint = { commitOid: subCommitOid, checkpointCoreAttrs }
      }
    }
    return seeded
  } catch (error) {
    await Promise.all([...seeded.values()].map((subCtx) => subCtx.scratch.cleanup()))
    throw error
  }
}
