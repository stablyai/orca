import { constants as bufferConstants } from 'node:buffer'
import { lstat } from 'node:fs/promises'
import { decodeGitCQuotedPath } from '#shared/git/paths/git-cquoted-path'
import type { FindOlderFiles } from './git-checkpoint-clean-older-files'
import { selectCleanDirectoryTargets } from './git-checkpoint-clean-selection'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { forEachFile } from './git-checkpoint-file-slices'
import {
  chunkPathspecs,
  isCaseVariantGitAttributesPath,
  listUnionLfsFilteredPaths
} from './git-checkpoint-lfs-filters'
import { isEffectiveGitAttributesPath } from './git-checkpoint-live-attributes'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import { foldersBelow, parseUnopenedFolders } from './git-checkpoint-unread-files'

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
  dirCandidates: readonly string[],
  closedFolders?: Set<string>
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
      // A rewind must not fail over how many files the agent made.
      { env, allowNonZeroExit: true, maxBuffer: bufferConstants.MAX_STRING_LENGTH }
    )
    if (result.exitCode !== 0) {
      throw new Error(
        result.stderr.trim() || 'Could not inspect untracked directories during restore.'
      )
    }
    for (const folder of closedFolders ? parseUnopenedFolders(target, result.stderr).folders : []) {
      closedFolders?.add(folder)
    }
    for (const entry of result.stdout.split('\0')) {
      if (entry.length > 0 && !entry.endsWith('/')) {
        dirFiles.push(entry)
      }
    }
  }
  return dirFiles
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
  liveAttrsGitArgs?: readonly string[],
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
): Promise<Set<string>> {
  const combined = await listUnionLfsFilteredPaths({
    target,
    paths,
    lfsFilters,
    env,
    liveAttrsEnv,
    liveAttrsGitArgs,
    syncLiveAttributes
  })
  for (const attrPath of effectiveAttrPaths) {
    combined.delete(attrPath)
  }
  return combined
}

/** Folders whose content nobody knew at capture, so everything in them stays. */
export type UnopenedFolders = {
  paths: readonly string[]
  cwdPrefix: string
  onKeptFiles?: () => void
}

const isInUnopened = (unopened: UnopenedFolders | undefined, entry: string): boolean =>
  unopened?.paths.some((folder) => entry.startsWith(folder)) ?? false

function listFoldersToKeep(
  unopened: UnopenedFolders | undefined,
  dirCandidates: readonly string[],
  closedFolders: ReadonlySet<string>
): string[] {
  // The agent may have renamed a folder around the user's closed one, so its path proves nothing.
  const closed = foldersBelow(unopened?.cwdPrefix ?? '', closedFolders)
  if (closed.some((folder) => !isInUnopened(unopened, folder))) {
    unopened?.onKeptFiles?.()
  }
  return [
    ...closed,
    ...(unopened?.paths ?? []),
    ...dirCandidates.filter((folder) => isInUnopened(unopened, folder))
  ]
}

async function findFilesToKeep(
  input: { findOlderFiles?: FindOlderFiles; unopened?: UnopenedFolders },
  files: readonly string[]
): Promise<Set<string>> {
  const { true: staying = [], false: others = [] } = Object.groupBy(files, (file) =>
    isInUnopened(input.unopened, file) ? 'true' : 'false'
  )
  if (staying.length > 0) {
    input.unopened?.onKeptFiles?.()
  }
  // In one call, because Git lists a folder that holds an ignored file one by one.
  const older = await input.findOlderFiles?.(others)
  return new Set([...staying, ...(older ?? [])])
}

/** Discover untracked paths to clean while validating path safety (when moving on host) and preserving LFS-filtered files and files that predate the checkpoint without being in it. */
export async function discoverCleanTargetsPreservingLfs(input: {
  target: CheckpointGitTarget
  longPaths: readonly string[]
  env: NodeJS.ProcessEnv
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
  liveAttrsEnv?: NodeJS.ProcessEnv
  liveAttrsGitArgs?: readonly string[]
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
  validateHostPaths?: boolean
  findOlderFiles?: FindOlderFiles
  unopened?: UnopenedFolders
}): Promise<{
  targets: string[]
  /** Those of `targets` in a folder that stays because of an older or LFS file in it. */
  keptFolderTargets: ReadonlySet<string>
  keptFiles: boolean
  attrPaths: string[]
}> {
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
  if (
    !(input.findOlderFiles && candidates.length > 0) &&
    !input.unopened?.paths.length &&
    input.lfsFilters.length === 0 &&
    (!protectedLfs || protectedLfs.size === 0)
  ) {
    return { targets: candidates, keptFolderTargets: new Set(), keptFiles: false, attrPaths: [] }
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
  const keptFolderTargets = new Set<string>()
  const attrPaths: string[] = []
  let keptFiles = false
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
    input.liveAttrsGitArgs,
    input.syncLiveAttributes
  )
  const closedFolders = new Set<string>()
  const dirFiles = await listUntrackedFilesInDirectories(
    input.target,
    input.longPaths,
    input.env,
    dirCandidates,
    closedFolders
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
    input.liveAttrsGitArgs,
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
  const olderFiles = await findFilesToKeep(input, [
    ...fileCandidates,
    ...dirFiles.filter((file) => !allProtectedInDirs.has(file))
  ])
  for (const file of fileCandidates) {
    if (olderFiles.has(file)) {
      keptFiles = true
    } else if (fileAttrs.has(file)) {
      attrPaths.push(file)
      targets.push(file)
    } else if (lfsFiles.has(file) || protectedLfs?.has(file)) {
      protectedLfs?.add(file)
      keptFiles = true
    } else {
      targets.push(file)
    }
  }
  await forEachFile(dirFiles, (file) => {
    if (olderFiles.has(file)) {
      allProtectedInDirs.add(file)
    }
  })
  // Git lists nothing in a folder it still can't open, but would remove the folder around it.
  for (const folder of listFoldersToKeep(input.unopened, dirCandidates, closedFolders)) {
    allProtectedInDirs.add(folder)
  }
  if (allProtectedInDirs.size === 0) {
    for (const dir of dirCandidates) {
      targets.push(dir)
    }
  } else {
    keptFiles = true
    const { wholeDirs, mixedFiles } = selectCleanDirectoryTargets(
      dirCandidates,
      dirFiles,
      allProtectedInDirs
    )
    for (const dir of wholeDirs) {
      targets.push(dir)
    }
    for (const file of mixedFiles) {
      // findOlderFiles has already kept the files whose path cannot be resolved.
      if (
        shouldValidate &&
        !input.findOlderFiles &&
        !resolveContainedHostTarget(input.target.cwd, file, input.wslDistro)
      ) {
        throw new Error(`Could not move untracked path during restore: ${file}`)
      }
      targets.push(file)
      if (input.findOlderFiles) {
        keptFolderTargets.add(file)
      }
    }
  }
  return { targets, keptFolderTargets, keptFiles, attrPaths }
}
