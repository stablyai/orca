import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isWslHostFailureExitCode } from '../../../wsl/execution/wsl-process-failure'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitResult,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import {
  isWorkspaceIgnored,
  resolveLocalGitCommonDir,
  resolveLocalGitTopLevel
} from './git-checkpoint-repo-probe'
import {
  probeCheckpoint,
  type CaptureLook,
  type CheckpointProbe
} from './git-checkpoint-capture-look'
import { listPopulatedSubmodules } from './git-checkpoint-restore-inspect'
import {
  captureIndexFingerprint,
  locateCaptureIndex,
  removeCaptureIndexesForScopes
} from './git-checkpoint-capture-index'
import { isCaptureIndexUnchanged } from './git-checkpoint-index-staleness'
import { readCheckpointCommitMetadata } from './git-checkpoint-commit-metadata'
import { listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { sweepStaleCheckpointScratch } from './git-checkpoint-scratch-sweep'

// SIGKILL would leave packed-refs.lock behind, which blocks every later ref deletion in the repository.
const REF_DELETE_TERMINATION_GRACE_MS = 60_000

/** Copy `fromRef` to `toRef` when the working tree matches the previous snapshot unchanged. */
export async function copyGitCheckpointRefIfUnchanged(
  target: CheckpointGitTarget,
  fromCheckpointRef: string,
  toCheckpointRef: string,
  includeSubmodules = true,
  look: CaptureLook = {},
  probe: CheckpointProbe | null = probeCheckpoint(target, fromCheckpointRef)
): Promise<boolean> {
  if (!probe) {
    return false
  }
  const [resolved, config] = await Promise.all([probe.repository, probe.config])
  // Exit code 1 says that nothing is configured; above that Git could not read the config.
  if (config.exitCode > 1) {
    return false
  }
  look.config = config
  const lines = resolved.stdout.split(/\r?\n/)
  if (resolved.exitCode !== 0 || lines.length !== 10 || lines[0]!.startsWith('--path-format')) {
    return false
  }
  const [
    gitCommonDir,
    topLevel,
    prefix = '',
    indexPath,
    commit,
    tree,
    head,
    currentHead,
    headTree
  ] = lines
  if (!gitCommonDir || !topLevel || !commit || !tree || !head || !currentHead || !headTree) {
    return false
  }
  if (await isWorkspaceIgnored(target, prefix)) {
    return false
  }
  const known = { gitCommonDir, indexPath, topLevel, prefix, head: currentHead, headTree }
  look.repository = { ...known, headExists: true }
  const unchanged = await isCaptureIndexUnchanged({
    target,
    location: locateCaptureIndex({ gitCommonDir, checkpointRef: toCheckpointRef, cwd: target.cwd }),
    readFingerprint: async () => {
      return {
        fingerprint: await captureIndexFingerprint({
          target,
          config: `${config.exitCode}\0${config.stdout}`,
          gitCommonDir,
          topLevel,
          prefix
        }),
        lfsFilters: listLfsFilterNames(config.stdout)
      }
    },
    topLevel,
    prefix,
    head,
    tree,
    readUnopenedFolders: async () =>
      (await readCheckpointCommitMetadata(target, commit)).unopenedFolders,
    currentHead,
    look
  })
  if (!unchanged) {
    return false
  }
  if (includeSubmodules) {
    let hasGitmodules = false
    try {
      await stat(path.join(topLevel, '.gitmodules'))
      hasGitmodules = true
    } catch {
      hasGitmodules = false
    }
    if (hasGitmodules) {
      for (const subCwd of await listPopulatedSubmodules(target)) {
        const subCopied = await copyGitCheckpointRefIfUnchanged(
          { ...target, cwd: subCwd },
          fromCheckpointRef,
          toCheckpointRef,
          false
        )
        if (!subCopied) {
          return false
        }
      }
    }
  }
  await runCheckpointGit(target, ['update-ref', toCheckpointRef, commit])
  return true
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)
    return true
  } catch {
    return false
  }
}

/** True only when `dirPath` is definitively absent or not a directory (`ENOENT` / `ENOTDIR` / non-dir); rethrows permission/I/O errors. */
export async function isLocalDirectoryAbsent(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath)
    return !info.isDirectory()
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
}

/** True when a local workspace and its recorded `gitCommonDir` (if any) are both definitively absent. */
export async function isAbsentLocalCleanupWorkspace(
  target: Pick<CheckpointGitTarget, 'cwd' | 'wslDistro'> & { gitCommonDir: string | null }
): Promise<boolean> {
  if (checkpointWslDistro(target.cwd, target.wslDistro)) {
    return false
  }
  return (
    (await isLocalDirectoryAbsent(target.cwd).catch(() => false)) &&
    (!target.gitCommonDir || (await isLocalDirectoryAbsent(target.gitCommonDir).catch(() => false)))
  )
}

/** True only when a local `cwd` exists and provably has no `.git` in it or any parent; Git would refuse to run there. */
export async function isOutsideLocalGitRepository(
  target: Pick<CheckpointGitTarget, 'cwd' | 'wslDistro'>
): Promise<boolean> {
  if (checkpointWslDistro(target.cwd, target.wslDistro)) {
    return false
  }
  // Git discovers from the physical directory, so walk the real path's parents, not a symlink's.
  let current = await realpath(target.cwd).catch(() => null)
  if (current === null) {
    return false
  }
  const info = await stat(current).catch(() => null)
  if (!info?.isDirectory()) {
    return false
  }
  for (let depth = 0; depth < 64; depth++) {
    try {
      await stat(path.join(current, '.git'))
      return false
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return false
      }
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return true
    }
    current = parent
  }
  return false
}

/** Throws when wsl.exe failed or was cut off: Git gave no answer, so nothing is known about the repository. */
async function askCleanupGit(
  target: CheckpointGitTarget,
  args: readonly string[]
): Promise<CheckpointGitResult> {
  const result = await runCheckpointGit(target, args, { allowNonZeroExit: true })
  // `wsl --terminate` ends a command with 1, which Git never answers here; a deleted folder's `cd` does.
  const cutOff = result.exitCode === 1 && !/\bcd:/.test(result.stderr)
  if (cutOff || isWslHostFailureExitCode(result.exitCode)) {
    throw new Error('wsl.exe could not run Git for the checkpoint clean-up')
  }
  return result
}

/** Delete checkpoint refs in one batched `update-ref --stdin -z` call; throws on Git error so callers retain cleanup debt. */
export async function deleteGitCheckpointRefs(
  target: CheckpointGitTarget,
  checkpointRefs: readonly string[],
  options: {
    removeScopeIndexes?: readonly string[]
    sweepScopePrefix?: string
    gitCommonDir?: string | null
    includeSubmodules?: boolean
  } = {}
): Promise<void> {
  const cleanupTarget: CheckpointGitTarget = {
    ...target,
    admissionTier: target.admissionTier ?? 'background'
  }
  const wslDistro = checkpointWslDistro(cleanupTarget.cwd, cleanupTarget.wslDistro)
  let gitTarget = cleanupTarget
  let gitDirArgs: string[] = []
  let resolvedCommonDir = options.gitCommonDir ?? null
  if (!wslDistro) {
    const cwdAbsent = await isLocalDirectoryAbsent(cleanupTarget.cwd)
    if (cwdAbsent) {
      if (!resolvedCommonDir || (await isLocalDirectoryAbsent(resolvedCommonDir))) {
        return
      }
      gitTarget = { ...cleanupTarget, cwd: resolvedCommonDir }
      gitDirArgs = ['--git-dir', resolvedCommonDir]
    } else if (!resolvedCommonDir) {
      resolvedCommonDir = await resolveLocalGitCommonDir(cleanupTarget.cwd)
    }
  } else {
    const probe = await askCleanupGit(cleanupTarget, ['rev-parse', '--git-common-dir'])
    if (probe.exitCode !== 0) {
      if (!resolvedCommonDir) {
        return
      }
      // A Linux folder does not name the distro, which so far only the cwd may have.
      gitTarget = { ...cleanupTarget, cwd: resolvedCommonDir, wslDistro }
      gitDirArgs = ['--git-dir', resolvedCommonDir]
      const commonCheck = await askCleanupGit(gitTarget, [
        ...gitDirArgs,
        'rev-parse',
        '--is-inside-git-dir'
      ])
      if (commonCheck.exitCode !== 0) {
        return
      }
    }
  }
  const refs = new Set(checkpointRefs)
  if (options.sweepScopePrefix) {
    const listed = await askCleanupGit(gitTarget, [
      ...gitDirArgs,
      'for-each-ref',
      '--format=%(refname)',
      options.sweepScopePrefix
    ])
    if (listed.exitCode === 0) {
      for (const line of listed.stdout.split(/\r?\n/)) {
        if (line) {
          refs.add(line)
        }
      }
    }
  }
  if (refs.size > 0) {
    const stdin = [...refs].map((ref) => `delete ${ref}\0\0`).join('')
    await runCheckpointGit(gitTarget, [...gitDirArgs, 'update-ref', '--stdin', '-z'], {
      stdin,
      terminationGraceMs: REF_DELETE_TERMINATION_GRACE_MS
    })
  }
  if (!wslDistro && resolvedCommonDir) {
    if (options.removeScopeIndexes && options.removeScopeIndexes.length > 0) {
      await removeCaptureIndexesForScopes(resolvedCommonDir, options.removeScopeIndexes)
    }
    // Not awaited: gigabytes of old folders would hold the workspace lock past the cleanup budget.
    void sweepStaleCheckpointScratch(resolvedCommonDir)
  }
  if (options.includeSubmodules === false || gitDirArgs.length > 0) {
    return
  }
  if (!wslDistro) {
    const modulesRoot = (await resolveLocalGitTopLevel(cleanupTarget.cwd)) ?? cleanupTarget.cwd
    if (!(await pathExists(path.join(modulesRoot, '.gitmodules')))) {
      return
    }
  }
  // Git 2.25+ safe gitlink check (avoids ls-files --format from Git 2.38+).
  const hasGitlinks = await runCheckpointGit(cleanupTarget, ['ls-files', '--stage', '-z'], {
    allowNonZeroExit: true
  })
    .then(
      (result) =>
        result.exitCode === 0 &&
        result.stdout.split('\0').some((entry) => entry.startsWith('160000 '))
    )
    .catch(() => false)
  if (!hasGitlinks) {
    return
  }
  for (const subCwd of await listPopulatedSubmodules(cleanupTarget)) {
    await deleteGitCheckpointRefs({ ...cleanupTarget, cwd: subCwd }, [...refs], {
      ...(options.sweepScopePrefix ? { sweepScopePrefix: options.sweepScopePrefix } : {}),
      removeScopeIndexes: options.removeScopeIndexes,
      includeSubmodules: false
    })
  }
}
