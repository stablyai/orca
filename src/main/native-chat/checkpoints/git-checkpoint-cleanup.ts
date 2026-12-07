import type { Stats } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import {
  isWorkspaceIgnored,
  readCaptureConfig,
  resolveLocalGitTopLevel
} from './git-checkpoint-repo-probe'
import { listPopulatedSubmodules } from './git-checkpoint-restore-inspect'
import {
  captureIndexFingerprint,
  locateCaptureIndex,
  removeCaptureIndexesForScopes
} from './git-checkpoint-capture-index'
import { isCaptureIndexUnchanged } from './git-checkpoint-index-staleness'
import { listLfsFilterNames } from './git-checkpoint-lfs-filters'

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

function isAbsentPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

/** Null only when the path is provably absent; other errors throw so callers keep cleanup debt. */
async function statIfPresent(filePath: string): Promise<Stats | null> {
  return stat(filePath).catch((error: unknown) => {
    if (isAbsentPathError(error)) {
      return null
    }
    throw error
  })
}

type LocalGitRepoProbe =
  | { kind: 'repo'; commonDir: string }
  | { kind: 'pruned'; gitDir: string }
  | { kind: 'none' | 'unusable' }

/** Find the repo Git would use at `cwd`; `none` means no `.git` above it, `pruned` a `.git` file whose gitdir is gone. */
async function probeLocalGitRepo(cwd: string): Promise<LocalGitRepoProbe> {
  let current = path.resolve(cwd)
  for (let depth = 0; depth < 64; depth++) {
    const dotGit = path.join(current, '.git')
    const info = await statIfPresent(dotGit)
    if (info) {
      let gitDir = dotGit
      if (info.isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))
        if (!match?.[1]) {
          return { kind: 'unusable' }
        }
        gitDir = path.resolve(current, match[1].trim())
        if (!(await statIfPresent(gitDir))) {
          return { kind: 'pruned', gitDir }
        }
      }
      const commonDir = await readFile(path.join(gitDir, 'commondir'), 'utf8').then(
        (content) => (content.trim() ? path.resolve(gitDir, content.trim()) : gitDir),
        (error: unknown) => {
          if (isAbsentPathError(error)) {
            return gitDir
          }
          throw error
        }
      )
      return (await statIfPresent(commonDir)) ? { kind: 'repo', commonDir } : { kind: 'unusable' }
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return { kind: 'none' }
    }
    current = parent
  }
  // Capture stops at the same depth and treats deeper folders as non-git.
  return { kind: 'none' }
}

/** True when `gitDir` was `<commonDir>/worktrees/<name>`; compares real paths since prune may remove `worktrees/`. */
async function isPrunedWorktreeOf(gitDir: string, commonDir: string): Promise<boolean> {
  const worktreesDir = path.dirname(gitDir)
  if (path.basename(worktreesDir) !== 'worktrees') {
    return false
  }
  const [owner, recorded] = await Promise.all([
    realpath(path.dirname(worktreesDir)).catch(() => null),
    realpath(commonDir).catch(() => null)
  ])
  return owner !== null && owner === recorded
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
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  let gitTarget = target
  let gitDirArgs: string[] = []
  let resolvedCommonDir = options.gitCommonDir ?? null
  if (!wslDistro) {
    const cwdExists = await pathExists(target.cwd)
    if (!cwdExists) {
      if (!resolvedCommonDir || !(await pathExists(resolvedCommonDir))) {
        return
      }
      gitTarget = { ...target, cwd: resolvedCommonDir }
      gitDirArgs = ['--git-dir', resolvedCommonDir]
    } else {
      const local = await probeLocalGitRepo(target.cwd)
      if (local.kind === 'repo') {
        resolvedCommonDir ??= local.commonDir
      } else if (
        local.kind === 'pruned' &&
        resolvedCommonDir &&
        (await isPrunedWorktreeOf(local.gitDir, resolvedCommonDir))
      ) {
        // A pruned linked worktree's submodule gitdirs went with it, so its refs remain only in the common dir.
        gitTarget = { ...target, cwd: resolvedCommonDir }
        gitDirArgs = ['--git-dir', resolvedCommonDir]
      } else if (local.kind === 'none' && !resolvedCommonDir) {
        // Capture publishes refs only where it finds a repo, so a folder with none cannot hold one.
        return
      }
    }
  } else {
    const probe = await runCheckpointGit(target, ['rev-parse', '--git-common-dir'], {
      allowNonZeroExit: true
    })
    if (probe.exitCode !== 0) {
      if (!resolvedCommonDir) {
        return
      }
      gitTarget = { ...target, cwd: resolvedCommonDir }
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
  if (
    options.removeScopeIndexes &&
    options.removeScopeIndexes.length > 0 &&
    !wslDistro &&
    resolvedCommonDir
  ) {
    await removeCaptureIndexesForScopes(resolvedCommonDir, options.removeScopeIndexes)
  }
  if (options.includeSubmodules === false || gitDirArgs.length > 0) {
    return
  }
  if (!wslDistro) {
    const modulesRoot = (await resolveLocalGitTopLevel(target.cwd)) ?? target.cwd
    if (!(await pathExists(path.join(modulesRoot, '.gitmodules')))) {
      return
    }
  }
  // Git 2.25+ safe gitlink check (avoids ls-files --format from Git 2.38+).
  const hasGitlinks = await runCheckpointGit(target, ['ls-files', '--stage', '-z'], {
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
  for (const subCwd of await listPopulatedSubmodules(target)) {
    await deleteGitCheckpointRefs({ ...target, cwd: subCwd }, [...refs], {
      ...(options.sweepScopePrefix ? { sweepScopePrefix: options.sweepScopePrefix } : {}),
      includeSubmodules: false
    })
  }
}
