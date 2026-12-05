import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  checkpointLongPathsArgs,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { disableLfsFilterConfigArgs, readLfsFilterNames } from './git-checkpoint-lfs-filters'
import { resolveCheckpointCommit, resolveLocalGitCommonDir } from './git-checkpoint-repo-probe'
import {
  cleanByAtomicMove,
  cleanWithoutBackup,
  discoverCleanTargetsPreservingLfs
} from './git-checkpoint-restore-clean'
import {
  filterNonLfsCheckpointPaths,
  preflightRestoreTargets,
  preflightSubmoduleCheckpoints,
  preflightWslCleanPaths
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

/** Restore the working tree to `checkpointRef` using a private scratch index so `.git/index` and HEAD stay untouched. */
export async function restoreGitCheckpoint(
  target: CheckpointGitTarget,
  checkpointRef: string,
  options: RestoreGitCheckpointOptions = {}
): Promise<boolean> {
  const commitOid = await resolveCheckpointCommit(target, checkpointRef)
  if (!commitOid) {
    return false
  }
  const submodulesToRestore =
    options.includeSubmodules === false
      ? []
      : await preflightSubmoduleCheckpoints(target, commitOid, checkpointRef)
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const longPaths = checkpointLongPathsArgs(wslDistro)
  const token = randomUUID()
  const localCommonDir = wslDistro ? null : await resolveLocalGitCommonDir(target.cwd)
  const tempIndex = wslDistro
    ? `/tmp/orca-restore-index-${token}`
    : path.join(localCommonDir ?? target.cwd, `orca-restore-index-${token}`)
  const scratchEnv = buildCheckpointEnv({ GIT_INDEX_FILE: tempIndex })
  const recreateWorkspace = async () =>
    wslDistro ? undefined : mkdir(target.cwd, { recursive: true })
  try {
    const [topLevelResult, lfsFilters, hasTracked] = await Promise.all([
      runCheckpointGit(target, ['rev-parse', '--show-toplevel']),
      readLfsFilterNames(target),
      hasTrackedFilesInCheckpoint(target, commitOid)
    ])
    const topLevel = topLevelResult.stdout.replace(/\r?\n$/, '') || target.cwd
    const topTarget: CheckpointGitTarget = {
      ...target,
      cwd: topLevel,
      ...(wslDistro ? { wslDistro } : {})
    }
    const sparseConfig = hasTracked
      ? await runCheckpointGit(target, ['config', '--bool', 'core.sparseCheckout'], {
          allowNonZeroExit: true
        })
      : null
    const sparseCheckout = sparseConfig?.stdout.trim() === 'true'
    if (hasTracked) {
      const rawLineConfig = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false']
      const noLfsArgs = disableLfsFilterConfigArgs(lfsFilters)
      await runCheckpointGit(
        target,
        sparseCheckout
          ? [
              ...CHECKPOINT_INDEX_CONFIG,
              ...noLfsArgs,
              '-c',
              'index.sparse=true',
              '-c',
              'advice.sparseIndexExpanded=false',
              'read-tree',
              '--reset',
              commitOid
            ]
          : [...CHECKPOINT_INDEX_CONFIG, ...noLfsArgs, 'read-tree', commitOid],
        { env: scratchEnv, terminationBarrier: true }
      )
      // Refresh scratch-index stat data without running LFS clean filters so .git/lfs/objects never grows.
      await runCheckpointGit(
        target,
        [
          ...CHECKPOINT_INDEX_CONFIG,
          ...longPaths,
          ...rawLineConfig,
          ...noLfsArgs,
          'update-index',
          '-q',
          '--refresh'
        ],
        { env: scratchEnv, allowNonZeroExit: true, terminationBarrier: true }
      )
      const diffRaw = await runCheckpointGit(
        target,
        [
          ...CHECKPOINT_INDEX_CONFIG,
          ...longPaths,
          ...rawLineConfig,
          ...noLfsArgs,
          'diff-files',
          '--raw',
          '-z',
          '--',
          '.'
        ],
        { env: scratchEnv, allowNonZeroExit: true }
      )
      if (diffRaw.exitCode !== 0) {
        throw new Error(
          diffRaw.stderr.trim() || 'Could not inspect the workspace for checkpoint restore.'
        )
      }
      const rawEntries = parseDiffFilesRaw(diffRaw.stdout)
      const nonLfsDiffPaths = new Set(
        await filterNonLfsCheckpointPaths(
          topTarget,
          rawEntries.map((entry) => entry.relFromTop),
          lfsFilters,
          scratchEnv
        )
      )
      const diffEntries = rawEntries.filter((entry) => nonLfsDiffPaths.has(entry.relFromTop))
      const manual =
        sparseCheckout && !wslDistro
          ? await filterNonLfsCheckpointPaths(
              topTarget,
              await listManualSparseSkipWorktreePaths(target, scratchEnv),
              lfsFilters,
              scratchEnv
            )
          : []
      // Preflight both diffEntries and sparse manual paths BEFORE any disk mutation.
      const approvedDirs = await preflightRestoreTargets({
        target,
        topLevel,
        relPaths: [...diffEntries.map((entry) => entry.relFromTop), ...manual],
        wslDistro,
        longPaths,
        scratchEnv,
        lfsFilters
      })
      if (wslDistro && (options.backup || lfsFilters.length > 0)) {
        await preflightWslCleanPaths(target, longPaths, scratchEnv, wslDistro, lfsFilters)
      }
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
      const restoreBase = [
        ...CHECKPOINT_INDEX_CONFIG,
        ...longPaths,
        ...rawLineConfig,
        ...noLfsArgs,
        'restore',
        '--no-recurse-submodules',
        '--source',
        commitOid,
        '--worktree',
        '--staged'
      ]
      if (diffEntries.length > 0) {
        // Restrict restore strictly to backed-up paths so concurrent saves to untouched files are never clobbered.
        await runCheckpointGit(
          target,
          [
            ...restoreBase,
            ...(sparseCheckout ? [] : ['--ignore-skip-worktree-bits']),
            '--pathspec-from-file=-',
            '--pathspec-file-nul'
          ],
          {
            env: scratchEnv,
            stdin: diffEntries.map((entry) => `:(top,literal)${entry.relFromTop}\0`).join(''),
            terminationBarrier: true
          }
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
        await runCheckpointGit(
          target,
          [
            ...restoreBase,
            '--ignore-skip-worktree-bits',
            '--pathspec-from-file=-',
            '--pathspec-file-nul'
          ],
          {
            env: scratchEnv,
            stdin: manual.map((entry) => `:(top,literal)${entry}\0`).join(''),
            terminationBarrier: true
          }
        )
      }
    }
    await recreateWorkspace()
    const protectedLfsPaths = new Set<string>()
    const cleanInput = {
      target,
      longPaths,
      env: scratchEnv,
      wslDistro,
      lfsFilters,
      protectedLfsPaths
    }
    if (options.backup) {
      // Removing a newly-created .gitignore can expose untracked files it hid; repeat up to 4 passes.
      let moved = await cleanByAtomicMove({ ...cleanInput, backup: options.backup })
      for (let pass = 1; pass < 4 && moved; pass++) {
        await recreateWorkspace()
        moved = await cleanByAtomicMove({ ...cleanInput, backup: options.backup })
      }
      if (moved) {
        await recreateWorkspace()
        const remaining = await discoverCleanTargetsPreservingLfs(cleanInput)
        if (remaining.targets.length > 0) {
          throw new Error('Could not clean the checkpoint workspace: untracked files remain.')
        }
      }
    } else {
      for (let pass = 0; pass < 4; pass++) {
        await recreateWorkspace()
        if (!(await cleanWithoutBackup(cleanInput))) {
          break
        }
      }
    }
    for (const sub of submodulesToRestore) {
      const subRestored = await restoreGitCheckpoint({ ...target, cwd: sub.cwd }, checkpointRef, {
        includeSubmodules: false,
        ...(options.backup ? { backup: options.backup } : {})
      })
      if (!subRestored && sub.required) {
        throw new Error(`Missing submodule checkpoint ref for ${sub.cwd}`)
      }
    }
    return true
  } finally {
    const hostTempIndex =
      wslDistro && process.platform === 'win32'
        ? toWindowsWslUncPath(tempIndex, wslDistro)
        : tempIndex
    await Promise.all([
      rm(hostTempIndex, { force: true }).catch(() => {}),
      rm(`${hostTempIndex}.lock`, { force: true }).catch(() => {})
    ])
  }
}
