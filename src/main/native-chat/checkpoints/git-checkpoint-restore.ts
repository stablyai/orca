import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { runWithTempApprovedDirBackup } from './git-checkpoint-approved-dir-backup'
import { createOlderFilesFinder, type FindOlderFiles } from './git-checkpoint-clean-older-files'
import { findRespelledCheckpointFiles } from './git-checkpoint-clean-respelled-files'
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

export type RestoreGitCheckpointOptions = {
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
    const {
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
    let effectiveLfsFilters: readonly string[] = ctx.lfsFilters
    // Pre-seed every submodule's live attributes, checkpoint blob validation, and info/attributes guards before the superproject mutates disk.
    seededSubmodules = await preseedSubmoduleRestoreContexts(target, ctx, submodulesToRestore)
    const recreateWorkspace = async () => {
      await options.assertFolderHolds?.()
      return wslDistro ? undefined : mkdir(target.cwd, { recursive: true })
    }
    const hasTracked = await hasTrackedFilesInCheckpoint(target, commitOid)
    const sparseCheckout =
      hasTracked &&
      (
        await runCheckpointGit(target, ['config', '--bool', 'core.sparseCheckout'], {
          allowNonZeroExit: true
        })
      ).stdout.trim() === 'true'
    const protectedLfsPaths = new Set<string>()
    let hashGitArgs = longPaths
    const allCtxs = new Set([ctx, ...superprojectCtxs, ...seededSubmodules.values()])
    const olderFilesFinder = (pathPrefix: string) =>
      createOlderFilesFinder({
        ctx,
        allCtxs: [...allCtxs],
        pathPrefix,
        capturedAtMs: options.capturedAtMs,
        gitArgs: hashGitArgs
      })
    const findFilesToKeep = async (files: readonly string[], find: FindOlderFiles) => {
      const kept = await find(files)
      if (options.capturedAtMs === null && kept.size > 0) {
        options.onKeptFilesOfUnknownAge?.()
      }
      for (const file of await findRespelledCheckpointFiles(ctx, cwdPrefix, files)) {
        kept.add(file)
      }
      return kept
    }
    const gitInfoExcludePath = localCommonDir ? path.join(localCommonDir, 'info', 'exclude') : null
    if (hasTracked) {
      // Only disable filters declared in Git config (including leftover `required=true`); undeclared trailer/attribute names never reach `-c`.
      const disableableFiltersFor = (filters: readonly string[]) => [
        ...new Set([
          ...lfsFilterConfig.lfsFilters,
          ...filters.filter((name) => lfsFilterConfig.declaredFilters.has(name))
        ])
      ]
      const worktreeArgsFor = (filters: readonly string[]) => [
        ...CHECKPOINT_INDEX_CONFIG,
        ...disableLfsFilterConfigArgs(disableableFiltersFor(filters)),
        ...longPaths,
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.safecrlf=false'
      ]
      const indexGitArgs = [
        ...CHECKPOINT_INDEX_CONFIG,
        ...disableLfsFilterConfigArgs(disableableFiltersFor(effectiveLfsFilters))
      ]
      let worktreeGitArgs = worktreeArgsFor(effectiveLfsFilters)
      const rawEntries = await listFilesChangedSinceCheckpoint({
        target,
        commitOid,
        env: scratchEnv,
        sparseCheckout,
        indexGitArgs,
        worktreeGitArgs
      })
      const checkpointCoreAttrs =
        preseeded?.prevalidatedCheckpoint?.commitOid === commitOid
          ? preseeded.prevalidatedCheckpoint.checkpointCoreAttrs
          : await liveAttrsTracker.getCheckpointCoreAttributes(commitOid)
      const resolved = await resolveRestoreCandidatesWithFallbackLfs({
        target,
        topTarget,
        commitOid,
        rawEntries,
        sparseCheckout,
        wslDistro,
        lfsFilters: effectiveLfsFilters,
        lfsFilterConfig,
        scratchEnv,
        liveAttrsTracker,
        checkpointCoreAttrs
      })
      const { diffEntries, manualEntries } = resolved
      if (resolved.lfsFilters !== effectiveLfsFilters) {
        effectiveLfsFilters = resolved.lfsFilters
        worktreeGitArgs = worktreeArgsFor(effectiveLfsFilters)
      }
      hashGitArgs = worktreeGitArgs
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
        lfsFilters: effectiveLfsFilters,
        liveAttrsEnv: liveAttrsTracker.getEnv(),
        liveAttrsGitArgs: liveAttrsTracker.getGitArgs(),
        syncLiveAttributes: liveAttrsTracker.syncPathsFromTop,
        gitInfoExcludePath,
        extraPolicyFiles: liveAttrsTracker.getPolicyFiles(),
        findOlderFiles: olderFilesFinder('')
      })
      await preflightCleanAndSeedLiveLfs({
        target,
        topLevel,
        longPaths,
        env: scratchEnv,
        wslDistro,
        lfsFilters: effectiveLfsFilters,
        hasBackup: Boolean(options.backup),
        allRestorePaths,
        cwdPrefix,
        protectedLfsPaths,
        liveAttrsTracker
      })
      const backUp = async (entries: typeof diffEntries | typeof manualEntries) => {
        if (options.backup) {
          // Backing up moves replaced directories away, so it is a write too.
          await options.assertFolderHolds?.()
          for (const entry of entries) {
            await options.backup.capturePath(
              topLevel,
              entry.relFromTop,
              wslDistro,
              entry.expectedBlobOid,
              commitOid,
              false,
              approvedDirs
            )
          }
          await options.backup.verifyPreRestoreUnchanged()
        }
      }
      await backUp(diffEntries)
      const restorePaths = async (paths: readonly string[], ignoreSkipWorktree: boolean) => {
        await options.assertFolderHolds?.()
        await runCheckpointGit(
          target,
          [
            ...worktreeGitArgs,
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
          hasBackup: Boolean(options.backup),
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
    }
    ctx.restoredPaths = ctx.unrestoredPaths
    ctx.unrestoredPaths = new Set()
    const findOlderFiles = olderFilesFinder(cwdPrefix)
    await runRestoreCleanPasses({
      target,
      longPaths,
      env: scratchEnv,
      wslDistro,
      lfsFilters: effectiveLfsFilters,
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
      findOlderFiles: findOlderFiles && ((files) => findFilesToKeep(files, findOlderFiles))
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
