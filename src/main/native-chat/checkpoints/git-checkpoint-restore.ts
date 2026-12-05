import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { runWithTempApprovedDirBackup } from './git-checkpoint-approved-dir-backup'
import {
  disableLfsFilterConfigArgs,
  filterNonLfsCheckpointPaths
} from './git-checkpoint-lfs-filters'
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
  listCheckpointBlobOids,
  listManualSparseSkipWorktreePaths,
  parseDiffFilesRaw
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
}

async function restoreGitCheckpointWithContext(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: RestoreGitCheckpointOptions,
  preseeded?: SeededRestoreContext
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
    const ctx = preseeded ?? (ownedCtx = await prepareSeededRestoreContext(target))
    const {
      wslDistro,
      longPaths,
      token,
      localCommonDir,
      scratchEnv,
      topLevel,
      cwdPrefix,
      topTarget,
      lfsFilters,
      liveAttrsTracker
    } = ctx
    // Pre-seed every submodule's live attributes, checkpoint blob validation, and info/attributes guards before the superproject mutates disk.
    seededSubmodules = await preseedSubmoduleRestoreContexts(
      target,
      ctx,
      submodulesToRestore,
      checkpointRef
    )
    const recreateWorkspace = async () =>
      wslDistro ? undefined : mkdir(target.cwd, { recursive: true })
    const hasTracked = await hasTrackedFilesInCheckpoint(target, commitOid)
    const sparseCheckout =
      hasTracked &&
      (
        await runCheckpointGit(target, ['config', '--bool', 'core.sparseCheckout'], {
          allowNonZeroExit: true
        })
      ).stdout.trim() === 'true'
    const protectedLfsPaths = new Set<string>()
    const gitInfoExcludePath = localCommonDir ? path.join(localCommonDir, 'info', 'exclude') : null
    if (hasTracked) {
      const indexGitArgs = [...CHECKPOINT_INDEX_CONFIG, ...disableLfsFilterConfigArgs(lfsFilters)]
      const worktreeGitArgs = [
        ...indexGitArgs,
        ...longPaths,
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.safecrlf=false'
      ]
      const readTreeArgs = sparseCheckout
        ? [
            ...indexGitArgs,
            '-c',
            'index.sparse=true',
            '-c',
            'advice.sparseIndexExpanded=false',
            'read-tree',
            '--reset',
            commitOid
          ]
        : [...indexGitArgs, 'read-tree', commitOid]
      await runCheckpointGit(target, readTreeArgs, { env: scratchEnv, terminationBarrier: true })
      // Refresh scratch-index stat data without running LFS clean filters so .git/lfs/objects never grows.
      await runCheckpointGit(target, [...worktreeGitArgs, 'update-index', '-q', '--refresh'], {
        env: scratchEnv,
        allowNonZeroExit: true,
        terminationBarrier: true
      })
      const diffRaw = await runCheckpointGit(
        target,
        [...worktreeGitArgs, 'diff-files', '--raw', '-z', '--', '.'],
        { env: scratchEnv, allowNonZeroExit: true }
      )
      if (diffRaw.exitCode !== 0) {
        throw new Error(
          diffRaw.stderr.trim() || 'Could not inspect the workspace for checkpoint restore.'
        )
      }
      const rawEntries = parseDiffFilesRaw(diffRaw.stdout)
      const checkpointCoreAttrsArgs =
        preseeded?.prevalidatedCheckpoint?.commitOid === commitOid
          ? preseeded.prevalidatedCheckpoint.checkpointCoreAttrsArgs
          : await liveAttrsTracker.getCheckpointGitArgs(commitOid)
      const exemptCoreAttrPath = liveAttrsTracker.getCoreAttributesRelFromTop()
      const nonLfsDiffPaths = new Set(
        await filterNonLfsCheckpointPaths(
          topTarget,
          rawEntries.map((entry) => entry.relFromTop),
          lfsFilters,
          scratchEnv,
          checkpointCoreAttrsArgs,
          exemptCoreAttrPath
        )
      )
      const diffEntries = rawEntries.filter((entry) => nonLfsDiffPaths.has(entry.relFromTop))
      const manual =
        sparseCheckout && !wslDistro
          ? await filterNonLfsCheckpointPaths(
              topTarget,
              await listManualSparseSkipWorktreePaths(target, scratchEnv),
              lfsFilters,
              scratchEnv,
              checkpointCoreAttrsArgs,
              exemptCoreAttrPath
            )
          : []
      const allRestorePaths = [...diffEntries.map((entry) => entry.relFromTop), ...manual]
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
        extraPolicyFiles: liveAttrsTracker.getPolicyFiles()
      })
      await preflightCleanAndSeedLiveLfs({
        target,
        topLevel,
        longPaths,
        env: scratchEnv,
        wslDistro,
        lfsFilters,
        hasBackup: Boolean(options.backup),
        allRestorePaths,
        cwdPrefix,
        protectedLfsPaths,
        liveAttrsTracker
      })
      if (options.backup) {
        for (const entry of diffEntries) {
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
      const restorePaths = (paths: readonly string[], ignoreSkipWorktree: boolean) =>
        runCheckpointGit(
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
      const applyTrackedRestore = async () => {
        if (diffEntries.length > 0) {
          // Restrict restore strictly to backed-up paths so concurrent saves to untouched files are never clobbered.
          await restorePaths(
            diffEntries.map((entry) => entry.relFromTop),
            !sparseCheckout
          )
        }
        if (manual.length > 0) {
          if (options.backup) {
            const oids = await listCheckpointBlobOids(topTarget, commitOid, manual)
            for (const entry of manual) {
              await options.backup.capturePath(
                topLevel,
                entry,
                wslDistro,
                oids.get(entry),
                commitOid,
                false,
                approvedDirs
              )
            }
            await options.backup.verifyPreRestoreUnchanged()
          }
          await restorePaths(manual, true)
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
    await runRestoreCleanPasses({
      target,
      longPaths,
      env: scratchEnv,
      wslDistro,
      lfsFilters,
      protectedLfsPaths,
      getLiveAttrsEnv: liveAttrsTracker.getEnv,
      getLiveAttrsGitArgs: liveAttrsTracker.getGitArgs,
      syncLiveAttributes: (pathsFromCwd) =>
        liveAttrsTracker.syncPathsFromTop(pathsFromCwd.map((entry) => `${cwdPrefix}${entry}`)),
      backup: options.backup,
      recreateWorkspace
    })
    for (const sub of submodulesToRestore) {
      const subRestored = await restoreGitCheckpointWithContext(
        { ...target, cwd: sub.cwd },
        checkpointRef,
        { includeSubmodules: false, ...(options.backup ? { backup: options.backup } : {}) },
        seededSubmodules.get(sub.cwd)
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
