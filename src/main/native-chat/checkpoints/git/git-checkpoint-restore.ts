import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { runWithTempApprovedDirBackup } from './git-checkpoint-approved-dir-backup'
import { createOlderFilesFinder, type FindOlderFiles } from './git-checkpoint-clean-older-files'
import { keepRespelledCheckpointFiles } from './git-checkpoint-clean-respelled-files'
import { disableLfsFilterConfigArgs } from './git-checkpoint-lfs-filters'
import { resolveRestoreCandidatesWithFallbackLfs } from './git-checkpoint-restore-candidates'
import {
  prepareSeededRestoreContext,
  preseedSubmoduleRestoreContexts,
  type SeededRestoreContext
} from './git-checkpoint-restore-context'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import { preflightCleanAndSeedLiveLfs, runRestoreCleanPasses } from './git-checkpoint-restore-clean'
import {
  preflightRestoreTargets,
  preflightSubmoduleCheckpoints
} from './git-checkpoint-restore-preflight'
import {
  hasTrackedFilesInCheckpoint,
  listFilesChangedSinceCheckpoint
} from './git-checkpoint-restore-inspect'
import type { RawWorkspaceBackup } from './git-checkpoint-raw-backup'
export { copyGitCheckpointRefIfUnchanged, deleteGitCheckpointRefs } from './git-checkpoint-cleanup'

export async function hasGitCheckpointRef(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<boolean> {
  return (await resolveCheckpointCommit(target, checkpointRef)) !== null
}

type RestoreGitCheckpointOptions = {
  includeSubmodules?: boolean
  backup?: RawWorkspaceBackup
  /** Throws when the folder is no longer the checkpoint's; run right before writes. */
  assertFolderHolds?: () => Promise<void>
  /**
   * When the checkpoint was taken; untracked files from before it that it does not hold are kept.
   * Null when unknown: any of them may be the user's, so all are kept.
   */
  capturedAtMs?: number | null
  /** Called when files were kept because nobody knows whether they are older than the checkpoint. */
  onKeptFilesOfUnknownAge?: () => void
}

/** The `-c` settings that keep LFS filters and line-ending conversion out of a tracked restore. */
function trackedRestoreGitArgs(
  { lfsFilterConfig, longPaths }: SeededRestoreContext,
  lfsFilters: readonly string[]
): { index: string[]; worktree: string[] } {
  // Only disable filters declared in Git config (including leftover `required=true`); undeclared trailer/attribute names never reach `-c`.
  const disableableFilters = new Set([
    ...lfsFilterConfig.lfsFilters,
    ...lfsFilters.filter((name) => lfsFilterConfig.declaredFilters.has(name))
  ])
  const index = [...CHECKPOINT_INDEX_CONFIG, ...disableLfsFilterConfigArgs([...disableableFilters])]
  return {
    index,
    worktree: [...index, ...longPaths, '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false']
  }
}

/**
 * Checks, backs up and restores the tracked files that differ from the checkpoint. Returns the LFS
 * filters to guard from here on, with any found on the way, and the Git arguments that disable them.
 */
async function restoreTrackedCheckpointFiles(input: {
  target: CheckpointGitTarget
  ctx: SeededRestoreContext
  backup: RawWorkspaceBackup | undefined
  assertFolderHolds: (() => Promise<void>) | undefined
  /** Filled with the LFS paths the clean passes must keep. */
  protectedLfsPaths: Set<string>
  findOlderFilesUnder: (
    pathPrefix: string,
    gitArgs: readonly string[]
  ) => FindOlderFiles | undefined
}): Promise<{ lfsFilters: readonly string[]; gitArgs: readonly string[] }> {
  const { target, ctx, backup, assertFolderHolds, protectedLfsPaths, findOlderFilesUnder } = input
  const {
    commitOid,
    wslDistro,
    longPaths,
    token,
    localCommonDir,
    scratchEnv,
    topLevel,
    cwdPrefix,
    topTarget,
    lfsFilterConfig,
    liveAttrsTracker
  } = ctx
  const sparseCheckout =
    (
      await runCheckpointGit(target, ['config', '--bool', 'core.sparseCheckout'], {
        allowNonZeroExit: true
      })
    ).stdout.trim() === 'true'
  const gitInfoExcludePath = localCommonDir ? path.join(localCommonDir, 'info', 'exclude') : null
  let lfsFilters: readonly string[] = ctx.lfsFilters
  let gitArgs = trackedRestoreGitArgs(ctx, lfsFilters)
  const rawEntries = await listFilesChangedSinceCheckpoint({
    target,
    commitOid,
    env: scratchEnv,
    sparseCheckout,
    indexGitArgs: gitArgs.index,
    worktreeGitArgs: gitArgs.worktree
  })
  const checkpointCoreAttrs =
    ctx.prevalidatedCheckpoint?.commitOid === commitOid
      ? ctx.prevalidatedCheckpoint.checkpointCoreAttrs
      : await liveAttrsTracker.getCheckpointCoreAttributes(commitOid)
  const resolved = await resolveRestoreCandidatesWithFallbackLfs({
    target,
    topTarget,
    commitOid,
    rawEntries,
    sparseCheckout,
    wslDistro,
    lfsFilters,
    lfsFilterConfig,
    scratchEnv,
    liveAttrsTracker,
    checkpointCoreAttrs
  })
  const { diffEntries, manualEntries } = resolved
  if (resolved.lfsFilters !== lfsFilters) {
    lfsFilters = resolved.lfsFilters
    gitArgs = trackedRestoreGitArgs(ctx, lfsFilters)
  }
  const allRestorePaths = [...diffEntries, ...manualEntries].map((entry) => entry.relFromTop)
  ctx.unrestoredPaths = new Set(allRestorePaths)
  // Preflight both diffEntries and sparse manual paths BEFORE any disk mutation.
  const approvedDirs = await preflightRestoreTargets({
    target,
    topLevel,
    relPaths: allRestorePaths,
    wslDistro,
    longPaths,
    scratchEnv,
    lfsFilters,
    liveAttrsEnv: liveAttrsTracker.getEnv(),
    liveAttrsGitArgs: liveAttrsTracker.getGitArgs(),
    syncLiveAttributes: liveAttrsTracker.syncPathsFromTop,
    gitInfoExcludePath,
    extraPolicyFiles: liveAttrsTracker.getPolicyFiles(),
    findOlderFiles: findOlderFilesUnder('', gitArgs.worktree)
  })
  await preflightCleanAndSeedLiveLfs({
    target,
    topLevel,
    longPaths,
    env: scratchEnv,
    wslDistro,
    lfsFilters,
    hasBackup: Boolean(backup),
    allRestorePaths,
    cwdPrefix,
    protectedLfsPaths,
    liveAttrsTracker
  })
  const backUp = async (entries: typeof diffEntries | typeof manualEntries) => {
    if (backup) {
      // Backing up moves replaced directories away, so it is a write too.
      await assertFolderHolds?.()
      for (const entry of entries) {
        await backup.capturePath(
          topLevel,
          entry.relFromTop,
          wslDistro,
          entry.expectedBlobOid,
          commitOid,
          false,
          approvedDirs
        )
      }
      await backup.verifyPreRestoreUnchanged()
    }
  }
  await backUp(diffEntries)
  const restorePaths = async (paths: readonly string[], ignoreSkipWorktree: boolean) => {
    await assertFolderHolds?.()
    await runCheckpointGit(
      target,
      [
        ...gitArgs.worktree,
        'restore',
        '--no-recurse-submodules',
        '--source',
        commitOid,
        '--worktree',
        '--staged',
        ...(ignoreSkipWorktree ? ['--ignore-skip-worktree-bits'] : []),
        '--pathspec-from-file=-',
        '--pathspec-file-nul'
      ],
      {
        env: scratchEnv,
        stdin: paths.map((entry) => `:(top,literal)${entry}\0`).join(''),
        terminationBarrier: true
      }
    )
  }
  const applyTrackedRestore = async () => {
    if (diffEntries.length > 0) {
      // Restrict restore strictly to backed-up paths so concurrent saves to untouched files are never clobbered.
      await restorePaths(
        diffEntries.map((entry) => entry.relFromTop),
        !sparseCheckout
      )
    }
    if (manualEntries.length > 0) {
      await backUp(manualEntries)
      await restorePaths(
        manualEntries.map((entry) => entry.relFromTop),
        true
      )
    }
  }
  await runWithTempApprovedDirBackup(
    {
      hasBackup: Boolean(backup),
      topLevel,
      relPaths: allRestorePaths,
      approvedDirs,
      wslDistro,
      backupParent: localCommonDir ?? target.cwd,
      commitOid,
      token
    },
    applyTrackedRestore
  )
  return { lfsFilters, gitArgs: gitArgs.worktree }
}

async function restoreGitCheckpointWithContext(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: RestoreGitCheckpointOptions,
  preseeded?: SeededRestoreContext,
  superprojectCtxs: readonly SeededRestoreContext[] = []
): Promise<boolean> {
  const commitOid =
    preseeded?.prevalidatedCheckpoint?.commitOid ??
    (await resolveCheckpointCommit(target, checkpointRef))
  if (!commitOid) {
    return false
  }
  const submodulesToRestore =
    options.includeSubmodules === false
      ? []
      : await preflightSubmoduleCheckpoints(target, commitOid, checkpointRef)
  let seededSubmodules = new Map<string, SeededRestoreContext>()
  let ownedCtx: SeededRestoreContext | null = null
  try {
    const ctx = preseeded ?? (ownedCtx = await prepareSeededRestoreContext(target, { commitOid }))
    const { wslDistro, longPaths, scratchEnv, cwdPrefix, liveAttrsTracker } = ctx
    // Pre-seed every submodule's live attributes, checkpoint blob validation, and info/attributes guards before the superproject mutates disk.
    seededSubmodules = await preseedSubmoduleRestoreContexts(target, ctx, submodulesToRestore)
    const recreateWorkspace = async () => {
      await options.assertFolderHolds?.()
      return wslDistro ? undefined : mkdir(target.cwd, { recursive: true })
    }
    const hasTracked = await hasTrackedFilesInCheckpoint(target, commitOid)
    const protectedLfsPaths = new Set<string>()
    const allCtxs = new Set([ctx, ...superprojectCtxs, ...seededSubmodules.values()])
    const findOlderFilesUnder = (pathPrefix: string, gitArgs: readonly string[]) =>
      createOlderFilesFinder({
        ctx,
        allCtxs: [...allCtxs],
        pathPrefix,
        capturedAtMs: options.capturedAtMs,
        gitArgs
      })
    const tracked = hasTracked
      ? await restoreTrackedCheckpointFiles({
          target,
          ctx,
          backup: options.backup,
          assertFolderHolds: options.assertFolderHolds,
          protectedLfsPaths,
          findOlderFilesUnder
        })
      : { lfsFilters: ctx.lfsFilters, gitArgs: longPaths }
    ctx.restoredPaths = ctx.unrestoredPaths
    ctx.unrestoredPaths = new Set()
    const findOlderFiles = findOlderFilesUnder(cwdPrefix, tracked.gitArgs)
    await runRestoreCleanPasses({
      target,
      longPaths,
      env: scratchEnv,
      wslDistro,
      lfsFilters: tracked.lfsFilters,
      protectedLfsPaths,
      getLiveAttrsEnv: liveAttrsTracker.getEnv,
      getLiveAttrsGitArgs: liveAttrsTracker.getGitArgs,
      syncLiveAttributes: (pathsFromCwd) =>
        liveAttrsTracker.syncPathsFromTop(pathsFromCwd.map((entry) => `${cwdPrefix}${entry}`)),
      backup: options.backup,
      assertFolderHolds: options.assertFolderHolds,
      recreateWorkspace,
      unopened: {
        paths: ctx.unopenedFolders,
        cwdPrefix,
        onKeptFiles: options.onKeptFilesOfUnknownAge
      },
      findOlderFiles: async (files) => {
        const kept = (await findOlderFiles?.(files)) ?? new Set<string>()
        if (options.capturedAtMs === null && kept.size > 0) {
          options.onKeptFilesOfUnknownAge?.()
        }
        if (hasTracked) {
          await keepRespelledCheckpointFiles(ctx, files, kept)
        }
        return kept
      }
    })
    for (const sub of submodulesToRestore) {
      const subRestored = await restoreGitCheckpointWithContext(
        { ...target, cwd: sub.cwd },
        checkpointRef,
        { ...options, includeSubmodules: false },
        seededSubmodules.get(sub.cwd),
        [...allCtxs]
      )
      if (!subRestored && sub.required) {
        throw new Error(`Missing submodule checkpoint ref for ${sub.cwd}`)
      }
    }
    return true
  } finally {
    await Promise.all([
      ownedCtx?.scratch.cleanup(),
      ...[...seededSubmodules.values()].map((subCtx) => subCtx.scratch.cleanup())
    ])
  }
}

/** Restore the working tree to `checkpointRef` using a private scratch index so `.git/index` and HEAD stay untouched. */
export async function restoreGitCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: RestoreGitCheckpointOptions = {}
): Promise<boolean> {
  return restoreGitCheckpointWithContext(target, checkpointRef, options)
}
