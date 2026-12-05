import { rm } from 'node:fs/promises'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { decodeGitCQuotedPath } from '../../../shared/git/paths/git-cquoted-path'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { assertParentContainedInRoot } from './git-checkpoint-file-identity'
import { chunkPathspecs, listLfsFilteredPaths } from './git-checkpoint-lfs-filters'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import { RawWorkspaceBackup, type ApprovedDirectorySnapshot } from './git-checkpoint-raw-backup'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

export async function listCleanDryRunCandidates(
  target: CheckpointGitTarget,
  longPaths: readonly string[],
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  const dryRun = await runCheckpointGit(
    target,
    [...longPaths, '-c', 'core.quotepath=false', 'clean', '-fdn', '--', '.'],
    { env: { ...env, LC_ALL: 'C' }, allowNonZeroExit: true, maxBuffer: LIST_MAX_BUFFER }
  )
  if (dryRun.exitCode !== 0) {
    throw new Error(dryRun.stderr.trim() || 'Could not inspect untracked files during restore.')
  }
  const candidates: string[] = []
  for (const line of dryRun.stdout.split(/\r?\n/)) {
    const match = /^Would remove (.+)$/.exec(line)
    if (!match?.[1]) {
      continue
    }
    const decoded = decodeGitCQuotedPath(match[1])
    if (decoded.includes('\uFFFD')) {
      throw new Error('Cannot restore checkpoint with non-UTF-8 untracked path names.')
    }
    candidates.push(decoded)
  }
  return candidates
}

async function listUntrackedFilesInDirectories(
  target: CheckpointGitTarget,
  longPaths: readonly string[],
  env: NodeJS.ProcessEnv,
  dirCandidates: readonly string[]
): Promise<string[]> {
  const dirFiles: string[] = []
  const chunks = chunkPathspecs(dirCandidates.map((dir) => `:(literal)${dir.replace(/\/+$/, '')}`))
  for (const chunk of chunks) {
    const result = await runCheckpointGit(
      target,
      [...longPaths, 'ls-files', '--others', '--exclude-standard', '-z', '--', ...chunk],
      { env, allowNonZeroExit: true, maxBuffer: LIST_MAX_BUFFER }
    )
    if (result.exitCode !== 0) {
      throw new Error(
        result.stderr.trim() || 'Could not inspect untracked directories during restore.'
      )
    }
    for (const entry of result.stdout.split('\0')) {
      if (entry.length > 0 && !entry.endsWith('/')) {
        dirFiles.push(entry)
      }
    }
  }
  return dirFiles
}

/** Discover untracked paths to clean while validating path safety (when moving on host) and preserving LFS-filtered files. */
export async function discoverCleanTargetsPreservingLfs(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
  validateHostPaths?: boolean
}): Promise<{ targets: string[]; skippedLfs: boolean }> {
  const candidates = await listCleanDryRunCandidates(input.target, input.longPaths, input.env)
  const shouldValidate = input.validateHostPaths !== false
  if (shouldValidate) {
    for (const candidate of candidates) {
      if (!resolveContainedHostTarget(input.target.cwd, candidate, input.wslDistro)) {
        throw new Error(`Could not move untracked path during restore: ${candidate}`)
      }
    }
  }
  const protectedLfs = input.protectedLfsPaths
  if (input.lfsFilters.length === 0 && (!protectedLfs || protectedLfs.size === 0)) {
    return { targets: candidates, skippedLfs: false }
  }
  const fileCandidates: string[] = []
  const dirCandidates: string[] = []
  for (const candidate of candidates) {
    if (candidate.endsWith('/')) {
      dirCandidates.push(candidate)
    } else {
      fileCandidates.push(candidate)
    }
  }
  const targets: string[] = []
  let skippedLfs = false
  const lfsFiles = await listLfsFilteredPaths(input.target, fileCandidates, input.lfsFilters, {
    env: input.env
  })
  for (const file of fileCandidates) {
    if (lfsFiles.has(file) || protectedLfs?.has(file)) {
      protectedLfs?.add(file)
      skippedLfs = true
    } else {
      targets.push(file)
    }
  }
  if (dirCandidates.length > 0) {
    const dirFiles = await listUntrackedFilesInDirectories(
      input.target,
      input.longPaths,
      input.env,
      dirCandidates
    )
    const lfsInDirs = await listLfsFilteredPaths(input.target, dirFiles, input.lfsFilters, {
      env: input.env
    })
    const allProtectedInDirs = new Set(lfsInDirs)
    if (protectedLfs) {
      for (const file of dirFiles) {
        if (protectedLfs.has(file)) {
          allProtectedInDirs.add(file)
        }
      }
      for (const file of lfsInDirs) {
        protectedLfs.add(file)
      }
    }
    if (allProtectedInDirs.size === 0) {
      targets.push(...dirCandidates)
    } else {
      skippedLfs = true
      const lfsDirList = [...allProtectedInDirs]
      for (const dir of dirCandidates) {
        if (!lfsDirList.some((entry) => entry.startsWith(dir))) {
          targets.push(dir)
          continue
        }
        for (const file of dirFiles) {
          if (file.startsWith(dir) && !allProtectedInDirs.has(file)) {
            if (
              shouldValidate &&
              !resolveContainedHostTarget(input.target.cwd, file, input.wslDistro)
            ) {
              throw new Error(`Could not move untracked path during restore: ${file}`)
            }
            targets.push(file)
          }
        }
      }
    }
  }
  return { targets, skippedLfs }
}

/** Discover exact non-LFS untracked paths and atomically move them into `backup` (never deleting unbacked saves). */
export async function cleanByAtomicMove(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
  backup: RawWorkspaceBackup
}): Promise<boolean> {
  const { targets } = await discoverCleanTargetsPreservingLfs({
    ...input,
    validateHostPaths: true
  })
  let movedAny = false
  for (const candidate of targets) {
    const outcome = await input.backup.moveOutPath(input.target.cwd, candidate, input.wslDistro)
    if (outcome === 'invalid') {
      throw new Error(`Could not move untracked path during restore: ${candidate}`)
    }
    if (outcome === 'moved') {
      movedAny = true
    }
  }
  return movedAny
}

/** Clean untracked non-LFS paths when restoring without a rollback backup. */
export async function cleanWithoutBackup(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
}): Promise<boolean> {
  const { targets, skippedLfs } = await discoverCleanTargetsPreservingLfs({
    ...input,
    validateHostPaths: false
  })
  if (targets.length === 0) {
    return false
  }
  if (!skippedLfs && input.lfsFilters.length === 0) {
    const cleaned = await runCheckpointGit(
      input.target,
      [...input.longPaths, 'clean', '-fd', '--', '.'],
      { env: { ...input.env, LC_ALL: 'C' }, allowNonZeroExit: true, terminationBarrier: true }
    )
    return cleaned.exitCode === 0 && /^Removing /m.test(cleaned.stdout)
  }
  const resolvedTargets: { hostBaseDir: string; hostPath: string }[] = []
  for (const candidate of targets) {
    const resolved = resolveContainedHostTarget(input.target.cwd, candidate, input.wslDistro)
    if (!resolved) {
      throw new Error(`Could not remove untracked path during restore: ${candidate}`)
    }
    await assertParentContainedInRoot(resolved.hostBaseDir, resolved.hostPath)
    resolvedTargets.push(resolved)
  }
  for (const resolved of resolvedTargets) {
    await rm(resolved.hostPath, { recursive: true, force: true })
  }
  return true
}

/**
 * For no-backup restores with colliding directories, atomically move-and-verify each approved
 * directory before running `fn` so late ignored/LFS files cannot be deleted by `git restore`.
 */
export async function runWithTempApprovedDirBackup<T>(
  input: {
    hasBackup: boolean
    topLevel: string
    relPaths: readonly string[]
    approvedDirs: ReadonlyMap<string, ApprovedDirectorySnapshot>
    wslDistro: string | undefined
    backupParent: string
    commitOid: string
    token: string
  },
  fn: () => Promise<T>
): Promise<T> {
  if (input.hasBackup || input.approvedDirs.size === 0) {
    return fn()
  }
  const parent =
    input.wslDistro && process.platform === 'win32'
      ? toWindowsWslUncPath('/tmp', input.wslDistro)
      : input.backupParent
  const tempBackup = await RawWorkspaceBackup.create(parent, `dir-${input.token.slice(0, 8)}`)
  try {
    for (const relPath of input.relPaths) {
      const resolved = resolveContainedHostTarget(input.topLevel, relPath, input.wslDistro)
      if (resolved && input.approvedDirs.has(resolved.hostPath)) {
        await tempBackup.capturePath(
          input.topLevel,
          relPath,
          input.wslDistro,
          undefined,
          input.commitOid,
          false,
          input.approvedDirs
        )
      }
    }
    const result = await fn()
    await tempBackup.cleanup()
    return result
  } catch (error) {
    const outcome = await tempBackup.rollback()
    if (outcome.failed === 0) {
      await tempBackup.cleanup()
    }
    throw error
  }
}

/** Run up to 4 cleanup passes (handling newly removed `.gitignore` layers) while preserving LFS paths. */
export async function runRestoreCleanPasses(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths: Set<string>
  backup: RawWorkspaceBackup | undefined
  recreateWorkspace: () => Promise<unknown>
}): Promise<void> {
  await input.recreateWorkspace()
  if (input.backup) {
    let moved = await cleanByAtomicMove({ ...input, backup: input.backup })
    for (let pass = 1; pass < 4 && moved; pass++) {
      await input.recreateWorkspace()
      moved = await cleanByAtomicMove({ ...input, backup: input.backup })
    }
    if (moved) {
      await input.recreateWorkspace()
      const remaining = await discoverCleanTargetsPreservingLfs(input)
      if (remaining.targets.length > 0) {
        throw new Error('Could not clean the checkpoint workspace: untracked files remain.')
      }
    }
    return
  }
  for (let pass = 0; pass < 4; pass++) {
    await input.recreateWorkspace()
    if (!(await cleanWithoutBackup(input))) {
      break
    }
  }
}
