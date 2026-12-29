import { randomUUID } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  isRoundTripSafeWslPosixPath,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import { createCheckpointBlobsReader, type CheckpointBlobs } from './git-checkpoint-blobs'
import { createRestoreScratchPaths } from './git-checkpoint-core-attributes-snapshot'
import {
  buildCheckpointEnv,
  checkpointLongPathsArgs,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { readCheckpointCommitMetadata } from './git-checkpoint-commit-metadata'
import { readLfsFilterConfig, type LfsFilterConfig } from './git-checkpoint-lfs-filters'
import type { CheckpointCoreAttributesResult } from './git-checkpoint-core-attributes'
import {
  createLiveGitAttributesTracker,
  type LiveGitAttributesTracker
} from './git-checkpoint-live-attributes'
import { toHostFsPath } from './git-checkpoint-path-containment'
import {
  resolveCheckpointGitCommonDir,
  resolveLocalGitCommonDir
} from './git-checkpoint-repo-probe'
import { resolveWslRevParsePath } from './git-checkpoint-wsl-paths'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

export type SeededRestoreContext = {
  commitOid: string
  readCheckpointBlobs: () => Promise<CheckpointBlobs>
  /** Checkpoint files the disk does not hold as captured; undefined until they were compared. */
  unrestoredPaths?: ReadonlySet<string>
  /** Checkpoint files the restore wrote back: those missing or changed when the rewind began. */
  restoredPaths?: ReadonlySet<string>
  wslDistro: string | undefined
  longPaths: readonly string[]
  token: string
  localCommonDir: string | null
  scratch: ReturnType<typeof createRestoreScratchPaths>
  scratchEnv: NodeJS.ProcessEnv
  topLevel: string
  cwdPrefix: string
  topTarget: CheckpointGitTarget
  /** Configured and capture-time LFS filters, plus `lfs` when `<gitCommonDir>/lfs` survives an uninstall; guards untracked/colliding paths. */
  lfsFilters: string[]
  lfsFilterConfig: LfsFilterConfig
  /** Folders below the target that Git could not open at capture, so nobody knows what they held. */
  unopenedFolders: readonly string[]
  liveAttrsTracker: LiveGitAttributesTracker
  prevalidatedCheckpoint?: {
    commitOid: string
    checkpointCoreAttrs: CheckpointCoreAttributesResult
  }
}

function resolveGitCommonDirFromRevParse(input: {
  rawCommonDir: string
  localCommonDir: string | null
  targetCwd: string
  topLevel: string
  cwdPrefix: string
  wslDistro: string | undefined
}): string | null {
  if (!input.wslDistro) {
    if (input.localCommonDir) {
      return input.localCommonDir
    }
    if (!input.rawCommonDir) {
      return null
    }
    return path.isAbsolute(input.rawCommonDir)
      ? input.rawCommonDir
      : path.resolve(input.targetCwd, input.rawCommonDir)
  }
  return resolveWslRevParsePath(input.rawCommonDir, input.topLevel, input.cwdPrefix)
}

/** Detect `<gitCommonDir>/lfs` (including symlinks) to keep LFS guards active after `git lfs uninstall`, failing safe on errors. */
async function hasGitLfsDirectory(
  gitCommonDir: string | null,
  wslDistro: string | undefined
): Promise<boolean> {
  if (!gitCommonDir) {
    return false
  }
  const lfsDir = wslDistro ? path.posix.join(gitCommonDir, 'lfs') : path.join(gitCommonDir, 'lfs')
  if (wslDistro && !isRoundTripSafeWslPosixPath(lfsDir, wslDistro)) {
    return true
  }
  const hostLfsDir = toHostFsPath(lfsDir, wslDistro)
  try {
    return (await stat(hostLfsDir)).isDirectory()
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return true
    }
    try {
      return (await lstat(hostLfsDir)).isSymbolicLink()
    } catch (lstatError) {
      return !isDefinitiveAbsence(lstatError)
    }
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
  options: {
    commitOid: string
    extraWorktreeRoots?: readonly WorktreeRootBounds[]
  }
): Promise<SeededRestoreContext> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const longPaths = checkpointLongPathsArgs(wslDistro)
  const token = randomUUID()
  const localCommonDir = wslDistro ? null : await resolveLocalGitCommonDir(target.cwd)
  const scratch = createRestoreScratchPaths(localCommonDir ?? target.cwd, token, wslDistro)
  try {
    const [topLevelResult, lfsFilterConfig, captured] = await Promise.all([
      runCheckpointGit(target, [
        'rev-parse',
        '--git-common-dir',
        '--show-toplevel',
        '--show-prefix'
      ]),
      readLfsFilterConfig(target),
      readCheckpointCommitMetadata(target, options.commitOid)
    ])
    const [rawCommonDir = '', rawTopLevel = '', cwdPrefix = ''] =
      topLevelResult.stdout.split(/\r?\n/)
    const topLevel = rawTopLevel || target.cwd
    const resolvedCommonDir = resolveGitCommonDirFromRevParse({
      rawCommonDir,
      localCommonDir,
      targetCwd: target.cwd,
      topLevel,
      cwdPrefix,
      wslDistro
    })
    // Keep capture-time LFS filters guarded even if later removed or reconfigured as non-LFS, since capture omitted their paths.
    const mergedLfsFilters = new Set([...lfsFilterConfig.lfsFilters, ...captured.lfsFilters])
    if (
      lfsFilterConfig.lfsFilters.length === 0 &&
      !mergedLfsFilters.has('lfs') &&
      (await hasGitLfsDirectory(resolvedCommonDir, wslDistro))
    ) {
      mergedLfsFilters.add('lfs')
    }
    const lfsFilters = [...mergedLfsFilters]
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
      extraWorktreeRoots: options.extraWorktreeRoots
    })
    await liveAttrsTracker.seedFromLiveIndex()
    return {
      commitOid: options.commitOid,
      readCheckpointBlobs: createCheckpointBlobsReader(target, options.commitOid),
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
      lfsFilterConfig,
      unopenedFolders: captured.unopenedFolders.flatMap((folder) =>
        cwdPrefix.startsWith(folder)
          ? ['']
          : folder.startsWith(cwdPrefix)
            ? [folder.slice(cwdPrefix.length)]
            : []
      ),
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
  submodules: readonly { cwd: string; required: boolean; commitOid: string }[]
): Promise<Map<string, SeededRestoreContext>> {
  const seeded = new Map<string, SeededRestoreContext>()
  if (submodules.length === 0) {
    return seeded
  }
  const parentRoot = await resolveWorktreeRootBounds(parentCtx)
  try {
    for (const sub of submodules) {
      const subTarget = { ...target, cwd: sub.cwd }
      const subCtx = await prepareSeededRestoreContext(subTarget, {
        commitOid: sub.commitOid,
        extraWorktreeRoots: [parentRoot]
      })
      seeded.set(sub.cwd, subCtx)
      const checkpointCoreAttrs = await subCtx.liveAttrsTracker.getCheckpointCoreAttributes(
        sub.commitOid
      )
      subCtx.prevalidatedCheckpoint = { commitOid: sub.commitOid, checkpointCoreAttrs }
    }
    return seeded
  } catch (error) {
    await Promise.all([...seeded.values()].map((subCtx) => subCtx.scratch.cleanup()))
    throw error
  }
}
