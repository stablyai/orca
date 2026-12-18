import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import {
  isWorkspaceIgnored,
  readCaptureConfig,
  resolveLocalGitCommonDir,
  resolveLocalGitTopLevel
} from './git-checkpoint-repo-probe'
import { listPopulatedSubmodules, scopedSubmodules } from './git-checkpoint-restore-inspect'
import { CHECKPOINT_DIRECTORY_SUFFIX } from './rewind-checkpoint-schema'
import {
  captureIndexFingerprint,
  locateCaptureIndex,
  removeCaptureIndexesForScopes
} from './git-checkpoint-capture-index'
import { isCaptureIndexUnchanged } from './git-checkpoint-index-staleness'
import { listLfsFilterNames } from './git-checkpoint-lfs-filters'
import { sweepStaleCheckpointScratch } from './git-checkpoint-scratch-sweep'

/** Copy `fromRef` to `toRef` when the working tree matches the previous snapshot unchanged. */
export async function copyGitCheckpointRefIfUnchanged(
  target: CheckpointGitTarget,
  fromCheckpointRef: string,
  toCheckpointRef: string,
  includeSubmodules = true
): Promise<boolean> {
  if (checkpointWslDistro(target.cwd, target.wslDistro)) {
    return false
  }
  const resolved = await runCheckpointGit(
    target,
    [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
      '--show-toplevel',
      '--show-prefix',
      `${fromCheckpointRef}^{commit}`,
      `${fromCheckpointRef}^{tree}`,
      `${fromCheckpointRef}^1`
    ],
    { allowNonZeroExit: true }
  )
  const lines = resolved.stdout.split(/\r?\n/)
  if (resolved.exitCode !== 0 || lines.length !== 7 || lines[0]!.startsWith('--path-format')) {
    return false
  }
  const [gitCommonDir = '', topLevel = '', prefix = '', commit = '', tree = '', head = ''] = lines
  if (!gitCommonDir || !topLevel || !commit || !tree || !head) {
    return false
  }
  if (await isWorkspaceIgnored(target, prefix)) {
    return false
  }
  const unchanged = await isCaptureIndexUnchanged({
    target,
    location: locateCaptureIndex({ gitCommonDir, checkpointRef: toCheckpointRef, cwd: target.cwd }),
    readFingerprint: async () => {
      const config = await readCaptureConfig(target)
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
    tree
  })
  if (!unchanged) {
    return false
  }
  const scoped = CHECKPOINT_DIRECTORY_SUFFIX.test(toCheckpointRef)
  if (includeSubmodules && (scoped || (await pathExists(path.join(topLevel, '.gitmodules'))))) {
    const children = scoped
      ? await scopedSubmodules(target, commit)
      : await listPopulatedSubmodules(target)
    for (const subCwd of children) {
      const subCopied = await copyGitCheckpointRefIfUnchanged(
        { ...target, cwd: subCwd },
        fromCheckpointRef,
        toCheckpointRef,
        scoped
      )
      if (!subCopied) {
        return false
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
    const probe = await runCheckpointGit(cleanupTarget, ['rev-parse', '--git-common-dir'], {
      allowNonZeroExit: true
    })
    if (probe.exitCode !== 0) {
      if (!resolvedCommonDir) {
        return
      }
      gitTarget = { ...cleanupTarget, cwd: resolvedCommonDir }
      gitDirArgs = ['--git-dir', resolvedCommonDir]
      const commonCheck = await runCheckpointGit(
        gitTarget,
        [...gitDirArgs, 'rev-parse', '--is-inside-git-dir'],
        { allowNonZeroExit: true }
      )
      if (commonCheck.exitCode !== 0) {
        return
      }
    }
  }
  const refs = new Set(checkpointRefs)
  if (options.sweepScopePrefix) {
    const listed = await runCheckpointGit(
      gitTarget,
      [...gitDirArgs, 'for-each-ref', '--format=%(refname)', options.sweepScopePrefix],
      { allowNonZeroExit: true }
    )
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
    await runCheckpointGit(gitTarget, [...gitDirArgs, 'update-ref', '--stdin', '-z'], { stdin })
  }
  if (!wslDistro && resolvedCommonDir) {
    if (options.removeScopeIndexes && options.removeScopeIndexes.length > 0) {
      await removeCaptureIndexesForScopes(resolvedCommonDir, options.removeScopeIndexes)
    }
    await sweepStaleCheckpointScratch(resolvedCommonDir)
  }
  if (options.includeSubmodules === false || gitDirArgs.length > 0) {
    return
  }
  const scoped = [...refs].some((ref) => CHECKPOINT_DIRECTORY_SUFFIX.test(ref))
  if (!scoped && !wslDistro) {
    const modulesRoot = (await resolveLocalGitTopLevel(cleanupTarget.cwd)) ?? cleanupTarget.cwd
    if (!(await pathExists(path.join(modulesRoot, '.gitmodules')))) {
      return
    }
  }
  // Git 2.25+ safe gitlink check (avoids ls-files --format from Git 2.38+).
  const hasGitlinks =
    scoped ||
    (await runCheckpointGit(cleanupTarget, ['ls-files', '--stage', '-z'], {
      allowNonZeroExit: true
    })
      .then(
        (result) =>
          result.exitCode === 0 &&
          result.stdout.split('\0').some((entry) => entry.startsWith('160000 '))
      )
      .catch(() => false))
  if (!hasGitlinks) {
    return
  }
  const children = scoped
    ? await scopedSubmodules(cleanupTarget)
    : await listPopulatedSubmodules(cleanupTarget)
  for (const subCwd of children) {
    await deleteGitCheckpointRefs({ ...cleanupTarget, cwd: subCwd }, [...refs], {
      ...(options.sweepScopePrefix ? { sweepScopePrefix: options.sweepScopePrefix } : {}),
      includeSubmodules: false
    })
  }
}
