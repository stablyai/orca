import { lstat } from 'node:fs/promises'
import { decodeGitCQuotedPath } from '../../../shared/git/paths/git-cquoted-path'
import { selectCleanDirectoryTargets } from './git-checkpoint-clean-selection'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import {
  chunkPathspecs,
  isCaseVariantGitAttributesPath,
  listLfsFilteredPaths
} from './git-checkpoint-lfs-filters'
import { isEffectiveGitAttributesPath } from './git-checkpoint-live-attributes'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

export { selectCleanDirectoryTargets } from './git-checkpoint-clean-selection'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

export async function listCleanDryRunCandidates(
  target: CheckpointGitTarget,
  longPaths: readonly string[],
  env: NodeJS.ProcessEnv,
  wslDistro?: string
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
    const hadDotSlash = decoded.startsWith('./')
    const stripped = hadDotSlash ? decoded.replace(/^(?:\.\/)+/, '') : decoded
    if (!stripped || stripped === '.') {
      candidates.push('./')
      continue
    }
    if (hadDotSlash && !stripped.endsWith('/')) {
      // In wholly untracked subdirectories, git emits `./sub` without a trailing `/` for directories.
      const resolved = resolveContainedHostTarget(target.cwd, stripped, wslDistro)
      if (resolved) {
        try {
          if ((await lstat(resolved.hostPath)).isDirectory()) {
            candidates.push(`${stripped}/`)
            continue
          }
        } catch (error) {
          const code =
            typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
          if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            throw error
          }
        }
      }
    }
    candidates.push(stripped)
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
  const pathspecs = dirCandidates.map((dir) => {
    const stripped = dir.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
    return !stripped || stripped === '.' ? '.' : `:(literal)${stripped}`
  })
  const chunks = chunkPathspecs(pathspecs)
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

function collectNestedGitAttributesPaths(paths: readonly string[]): string[] {
  const dirs = new Set<string>()
  for (const file of paths) {
    let slash = file.indexOf('/')
    while (slash !== -1) {
      dirs.add(`${file.slice(0, slash + 1)}.gitattributes`)
      slash = file.indexOf('/', slash + 1)
    }
  }
  return [...dirs]
}

async function collectEffectiveAttrPaths(
  cwd: string,
  paths: readonly string[],
  wslDistro: string | undefined
): Promise<Set<string>> {
  const effective = new Set<string>()
  for (const file of paths) {
    if (
      isCaseVariantGitAttributesPath(file) &&
      (await isEffectiveGitAttributesPath(cwd, file, wslDistro))
    ) {
      effective.add(file)
    }
  }
  return effective
}

async function listProtectedLfsPaths(
  target: CheckpointGitTarget,
  paths: readonly string[],
  lfsFilters: readonly string[],
  env: NodeJS.ProcessEnv,
  effectiveAttrPaths: ReadonlySet<string>,
  liveAttrsEnv?: NodeJS.ProcessEnv,
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
): Promise<Set<string>> {
  if (paths.length === 0 || lfsFilters.length === 0) {
    return new Set()
  }
  if (liveAttrsEnv && syncLiveAttributes) {
    // Sync any ancestor `.gitattributes` (including ignored nested rule files) so live root macros combine with nested rules.
    const nestedAttrs = collectNestedGitAttributesPaths(paths)
    if (nestedAttrs.length > 0) {
      await syncLiveAttributes(nestedAttrs)
    }
  }
  const [worktreeLfs, liveLfs] = await Promise.all([
    listLfsFilteredPaths(target, paths, lfsFilters, { env }),
    liveAttrsEnv
      ? listLfsFilteredPaths(target, paths, lfsFilters, { cached: true, env: liveAttrsEnv })
      : Promise.resolve(new Set<string>())
  ])
  const combined = new Set<string>()
  for (const file of worktreeLfs) {
    if (!effectiveAttrPaths.has(file)) {
      combined.add(file)
    }
  }
  for (const file of liveLfs) {
    if (!effectiveAttrPaths.has(file)) {
      combined.add(file)
    }
  }
  return combined
}

/** Discover untracked paths to clean while validating path safety (when moving on host) and preserving LFS-filtered files. */
export async function discoverCleanTargetsPreservingLfs(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
  liveAttrsEnv?: NodeJS.ProcessEnv
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
  validateHostPaths?: boolean
}): Promise<{ targets: string[]; skippedLfs: boolean; attrPaths: string[] }> {
  let candidates = await listCleanDryRunCandidates(
    input.target,
    input.longPaths,
    input.env,
    input.wslDistro
  )
  if (candidates.includes('./')) {
    // Expand root marker (e.g. Git 2.25 in wholly untracked subdirs) into contained files before host-path validation.
    const expanded = await listUntrackedFilesInDirectories(
      input.target,
      input.longPaths,
      input.env,
      ['.']
    )
    candidates = [...new Set(expanded)]
  }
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
    return { targets: candidates, skippedLfs: false, attrPaths: [] }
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
  const attrPaths: string[] = []
  let skippedLfs = false
  const fileAttrs = await collectEffectiveAttrPaths(
    input.target.cwd,
    fileCandidates,
    input.wslDistro
  )
  const lfsFiles = await listProtectedLfsPaths(
    input.target,
    fileCandidates,
    input.lfsFilters,
    input.env,
    fileAttrs,
    input.liveAttrsEnv,
    input.syncLiveAttributes
  )
  for (const file of fileCandidates) {
    if (fileAttrs.has(file)) {
      attrPaths.push(file)
      targets.push(file)
    } else if (lfsFiles.has(file) || protectedLfs?.has(file)) {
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
    const dirAttrs = await collectEffectiveAttrPaths(input.target.cwd, dirFiles, input.wslDistro)
    for (const file of dirAttrs) {
      attrPaths.push(file)
    }
    const lfsInDirs = await listProtectedLfsPaths(
      input.target,
      dirFiles,
      input.lfsFilters,
      input.env,
      dirAttrs,
      input.liveAttrsEnv,
      input.syncLiveAttributes
    )
    const allProtectedInDirs = new Set(lfsInDirs)
    if (protectedLfs) {
      for (const file of dirFiles) {
        if (!dirAttrs.has(file) && protectedLfs.has(file)) {
          allProtectedInDirs.add(file)
        }
      }
      for (const file of lfsInDirs) {
        protectedLfs.add(file)
      }
    }
    if (allProtectedInDirs.size === 0) {
      for (const dir of dirCandidates) {
        targets.push(dir)
      }
    } else {
      skippedLfs = true
      const { wholeDirs, mixedFiles } = selectCleanDirectoryTargets(
        dirCandidates,
        dirFiles,
        allProtectedInDirs
      )
      for (const dir of wholeDirs) {
        targets.push(dir)
      }
      for (const file of mixedFiles) {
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
  return { targets, skippedLfs, attrPaths }
}
