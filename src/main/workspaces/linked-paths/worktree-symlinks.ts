import { symlink, mkdir, stat, lstat, unlink, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import {
  canCloneWithApfs,
  canCloneWithLinuxReflink,
  defaultApfsCloneDeps,
  sharedDarwinFilesystemCache,
  tryCloneWorktreePathWithApfs,
  tryCloneWorktreePathWithLinuxReflink,
  type ApfsCloneDeps,
  type DarwinFilesystemCache
} from './worktree-apfs-clone'
import {
  createWorktreeCopyBudgetTracker,
  type SkippedWorktreeCopyPath,
  type WorktreeCopyBudget
} from './worktree-include-copy-budget'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { getSafeRelativePath } from '../../git/worktrees/content-paths/worktree-symlink-detection'
import { copyPath } from '#shared/copy-path'
import { hasErrorCode, isFileMissing } from '#shared/errors/errno-code'
import { realpathAcrossWslDriveMount } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { resolveContainedTargetParent } from './worktree-target-containment'

type WorktreeLinkedPathOptions = {
  platform?: NodeJS.Platform
  cloneWorktreePath?: (source: string, target: string, sourceIsDirectory: boolean) => Promise<void>
  apfsCloneDeps?: ApfsCloneDeps
  copyBudget?: WorktreeCopyBudget
}

// link prefers APFS clone then symlink; copy requires independent content; share always links so one install serves all worktrees.
type WorktreeMaterializeMode = 'link' | 'copy' | 'share'

/** Try privilege-free Windows junctions first, retaining symlink fallback for UNC targets such as WSL. */
export function worktreeSymlinkTypeCandidates(
  platform: NodeJS.Platform,
  sourceIsDirectory: boolean
): ('junction' | 'dir' | 'file')[] {
  if (!sourceIsDirectory) {
    return ['file']
  }
  return platform === 'win32' ? ['junction', 'dir'] : ['dir']
}

async function symlinkWorktreePath(
  source: string,
  target: string,
  sourceIsDirectory: boolean,
  platform: NodeJS.Platform
): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  // Windows needs an explicit link type; POSIX safely ignores it.
  const candidates = worktreeSymlinkTypeCandidates(platform, sourceIsDirectory)
  for (let index = 0; index < candidates.length; index++) {
    try {
      await symlink(source, target, candidates[index])
      return
    } catch (error) {
      if (index === candidates.length - 1) {
        throw error
      }
    }
  }
}

/** Copies a relative link as written while it stays inside linkRoot; false leaves it to fs.cp. */
async function copyContainedRelativeLink(
  source: string,
  target: string,
  linkRoot: string
): Promise<boolean> {
  if (!(await lstat(source)).isSymbolicLink()) {
    return false
  }
  const linkText = await readlink(source)
  if (
    isAbsolute(linkText) ||
    !isDescendantOrEqualExact(resolve(dirname(target), linkText), linkRoot)
  ) {
    return false
  }
  await symlink(linkText, target)
  return true
}

async function copyWorktreePath(
  source: string,
  target: string,
  linkRoot: string,
  platform: NodeJS.Platform
): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  await copyPath(source, target, {
    recursive: true,
    // Preserve targets created by racing processes after preflight.
    force: false,
    errorOnExist: false,
    // fs.cp points relative links at the source; Windows needs that to detect the link type.
    filter:
      platform === 'win32'
        ? undefined
        : async (entry, copy) => !(await copyContainedRelativeLink(entry, copy, linkRoot))
  })
}

/** Predicted clone failed and a real-copy fallback would exceed the byte budget. */
class WorktreeCopyBudgetFallbackError extends Error {
  constructor(target: string) {
    super(`APFS clone failed and a real copy of "${target}" would exceed the copy budget`)
    this.name = 'WorktreeCopyBudgetFallbackError'
  }
}

async function createWorktreeLinkedPath(
  source: string,
  copySource: string,
  target: string,
  sourceIsDirectory: boolean,
  sourceIsSymbolicLink: boolean,
  mode: WorktreeMaterializeMode,
  options: WorktreeLinkedPathOptions,
  apfsFilesystemCache: DarwinFilesystemCache,
  predictedCopyOnWrite: boolean,
  realCopyFallbackAllowed: () => boolean,
  worktreePath: string
): Promise<'linked' | 'copied'> {
  if (
    mode !== 'share' &&
    options.platform === 'darwin' &&
    (!sourceIsSymbolicLink || mode === 'copy')
  ) {
    if (
      await tryCloneWorktreePathWithApfs(
        copySource,
        target,
        sourceIsDirectory,
        options.cloneWorktreePath,
        options.apfsCloneDeps ?? defaultApfsCloneDeps,
        apfsFilesystemCache
      )
    ) {
      return 'copied'
    }
    // Whenever the probe predicted CoW (skipping byte charges), bill the real-copy fallback even on ApfsCloneUnavailableError.
    if (mode === 'copy' && predictedCopyOnWrite && !realCopyFallbackAllowed()) {
      throw new WorktreeCopyBudgetFallbackError(target)
    }
  }
  if (
    mode === 'copy' &&
    options.platform === 'linux' &&
    !options.cloneWorktreePath &&
    predictedCopyOnWrite
  ) {
    if (await tryCloneWorktreePathWithLinuxReflink(copySource, target, worktreePath)) {
      return 'copied'
    }
    if (!realCopyFallbackAllowed()) {
      throw new WorktreeCopyBudgetFallbackError(target)
    }
  }
  if (mode === 'copy') {
    await copyWorktreePath(
      copySource,
      target,
      // A dereferenced entry moved, so only links within it still fit.
      sourceIsSymbolicLink ? target : worktreePath,
      options.platform ?? process.platform
    )
    return 'copied'
  }
  await symlinkWorktreePath(source, target, sourceIsDirectory, options.platform ?? process.platform)
  return 'linked'
}

/** Probe copy-on-write eligibility without writing, so clone bytes can remain uncharged. */
async function copyIsCopyOnWrite(
  source: string,
  worktreePath: string,
  options: WorktreeLinkedPathOptions,
  apfsFilesystemCache: DarwinFilesystemCache
): Promise<boolean> {
  if (options.platform === 'linux') {
    return !options.cloneWorktreePath && canCloneWithLinuxReflink(source, worktreePath)
  }
  if (options.platform !== 'darwin') {
    return false
  }
  // Injected clones avoid host-dependent filesystem probes in tests.
  return options.cloneWorktreePath
    ? true
    : canCloneWithApfs(
        source,
        worktreePath,
        options.apfsCloneDeps ?? defaultApfsCloneDeps,
        apfsFilesystemCache
      )
}

async function targetExists(target: string): Promise<boolean> {
  try {
    // lstat preserves even broken preexisting symlinks.
    await lstat(target)
    return true
  } catch {
    return false
  }
}

async function materializeWorktreePaths(
  primaryPath: string,
  worktreePath: string,
  paths: readonly string[],
  mode: WorktreeMaterializeMode,
  options: WorktreeLinkedPathOptions = {}
): Promise<{ skipped: SkippedWorktreeCopyPath[]; linkedDirectories: string[] }> {
  const effectiveOptions = { platform: process.platform, ...options }
  // Reuse the process-wide volume probe cache for default deps; isolate custom test deps.
  const apfsFilesystemCache: DarwinFilesystemCache = options.apfsCloneDeps
    ? new Map()
    : sharedDarwinFilesystemCache
  const copyBudget = createWorktreeCopyBudgetTracker(options.copyBudget)
  const skipped: SkippedWorktreeCopyPath[] = []
  const linkedDirectories: string[] = []
  const canonicalWorktreeRoot = await realpathAcrossWslDriveMount(worktreePath)
    .then((p) => resolve(p))
    .catch(() => null)
  if (!canonicalWorktreeRoot) {
    return { skipped, linkedDirectories }
  }

  for (const rawPath of paths) {
    const safePath = getSafeRelativePath(rawPath, { preserveEdgeSpaces: mode === 'copy' })
    if (!safePath.safe) {
      console.warn(`[worktree-symlinks] Skipping unsafe path "${rawPath}"`)
      continue
    }

    const source = resolve(primaryPath, safePath.rel)
    const target = resolve(worktreePath, safePath.rel)

    let sourceIsDirectory = false
    let sourceIsSymbolicLink = false
    try {
      sourceIsSymbolicLink = (await lstat(source)).isSymbolicLink()
      const s = await stat(source)
      sourceIsDirectory = s.isDirectory()
    } catch {
      // Missing source is normal on fresh clones; do not leave a dangling link.
      continue
    }

    if (await targetExists(target)) {
      continue
    }

    if (
      (await resolveContainedTargetParent(worktreePath, canonicalWorktreeRoot, safePath.rel)) ===
      null
    ) {
      console.warn(
        `[worktree-symlinks] Skipping "${safePath.rel}": parent resolves outside worktree`
      )
      continue
    }

    // Copy-mode entries must own their content; dereference top-level symlinks so edits cannot reach shared targets.
    let copySource = source
    let bytesAreCopied = true
    let measuredBytes = 0
    if (mode === 'copy') {
      try {
        if (sourceIsSymbolicLink) {
          copySource = await realpath(source)
        }
        // Clones incur entry work without byte-copy cost; charge only actual byte-for-byte copying.
        bytesAreCopied = !(await copyIsCopyOnWrite(
          copySource,
          worktreePath,
          effectiveOptions,
          apfsFilesystemCache
        ))
        const verdict = await copyBudget.admit(copySource, { bytesAreCopied })
        if (!verdict.withinBudget) {
          // Refuse before copying: fs.cp cannot cancel mid-copy and would leave partial content.
          skipped.push({ path: safePath.rel, reason: verdict.reason })
          console.warn(
            `[worktree-symlinks] Skipping "${safePath.rel}": copy exceeds the worktree copy budget (${verdict.reason})`
          )
          continue
        }
        measuredBytes = verdict.bytes
      } catch (error) {
        console.error(`[worktree-symlinks] Failed to size "${safePath.rel}" (${source}):`, error)
        continue
      }
    }

    try {
      if (
        (await resolveContainedTargetParent(worktreePath, canonicalWorktreeRoot, safePath.rel, {
          createMissing: true
        })) === null
      ) {
        console.warn(
          `[worktree-symlinks] Skipping "${safePath.rel}": parent resolves outside worktree`
        )
        continue
      }
      const outcome = await createWorktreeLinkedPath(
        source,
        copySource,
        target,
        sourceIsDirectory,
        sourceIsSymbolicLink,
        mode,
        effectiveOptions,
        apfsFilesystemCache,
        !bytesAreCopied,
        () => bytesAreCopied || copyBudget.chargeBytes(measuredBytes),
        worktreePath
      )
      if (outcome === 'linked' && sourceIsDirectory) {
        linkedDirectories.push(safePath.rel)
      }
    } catch (error) {
      if (error instanceof WorktreeCopyBudgetFallbackError) {
        // Failed directory clones can leave reserved contents; file clone publication leaves no partial target.
        skipped.push({
          path: safePath.rel,
          reason: 'bytes',
          ...(sourceIsDirectory ? { mayBePartial: true } : {})
        })
        console.warn(`[worktree-symlinks] Skipping "${safePath.rel}": ${error.message}`)
        continue
      }
      console.error(
        `[worktree-symlinks] Failed to link "${safePath.rel}" (${source} -> ${target}):`,
        error
      )
    }
  }
  return { skipped, linkedDirectories }
}

/** Returns the directories it created as links; clones and files are left out. */
export async function createWorktreeLinkedPaths(
  primaryPath: string,
  worktreePath: string,
  paths: readonly string[],
  options: WorktreeLinkedPathOptions = {}
): Promise<string[]> {
  return (await materializeWorktreePaths(primaryPath, worktreePath, paths, 'link', options))
    .linkedDirectories
}

/** Copy includes independently, isolate per-path failures, and report budget refusals to the creator. */
export async function createWorktreeCopiedPaths(
  primaryPath: string,
  worktreePath: string,
  paths: readonly string[],
  options: WorktreeLinkedPathOptions = {}
): Promise<SkippedWorktreeCopyPath[]> {
  return (await materializeWorktreePaths(primaryPath, worktreePath, paths, 'copy', options)).skipped
}

/** Shared directories always link; cloning would defeat one-install-for-all dependency sharing. */
export async function createWorktreeSharedPaths(
  primaryPath: string,
  worktreePath: string,
  paths: readonly string[],
  options: WorktreeLinkedPathOptions = {}
): Promise<string[]> {
  return (await materializeWorktreePaths(primaryPath, worktreePath, paths, 'share', options))
    .linkedDirectories
}

export type RemovedWorktreeLink = {
  worktreePath: string
  /** Where the worktree really was before the unlink, so a later swap cannot move the boundary. */
  canonicalWorktreeRoot: string
  relativePath: string
  linkText: string
  toDirectory: boolean
}

/** Unlinks configured symlinks before Git removal, so they do not look untracked; regular files stay. */
export async function removeWorktreeLinkedPaths(
  worktreePath: string,
  paths: readonly string[]
): Promise<RemovedWorktreeLink[]> {
  const removed: RemovedWorktreeLink[] = []
  const canonicalWorktreeRoot = await realpathAcrossWslDriveMount(worktreePath)
    .then((p) => resolve(p))
    .catch(() => null)
  if (!canonicalWorktreeRoot) {
    return removed
  }
  for (const rawPath of paths) {
    const safePath = getSafeRelativePath(rawPath)
    if (!safePath.safe) {
      continue
    }
    if (
      (await resolveContainedTargetParent(worktreePath, canonicalWorktreeRoot, safePath.rel, {
        requireExisting: true
      })) === null
    ) {
      continue
    }
    const target = resolve(worktreePath, safePath.rel)
    try {
      const s = await lstat(target)
      if (s.isSymbolicLink()) {
        const linkText = await readlink(target)
        const toDirectory = await stat(target).then(
          (source) => source.isDirectory(),
          () => false
        )
        await unlink(target)
        removed.push({
          worktreePath,
          canonicalWorktreeRoot,
          relativePath: safePath.rel,
          linkText,
          toDirectory
        })
      }
    } catch (error) {
      if (!isFileMissing(error)) {
        console.error(`[worktree-symlinks] Failed to remove "${safePath.rel}" (${target}):`, error)
      }
    }
  }
  return removed
}

/** Puts back links a refused removal took out, never outside the worktree; a path that is in use again stays as it is. */
export async function restoreWorktreeLinkedPaths(
  removed: readonly RemovedWorktreeLink[]
): Promise<void> {
  // Removal order is child first, so a parent that is itself a link must come back before it.
  for (const link of removed.toReversed()) {
    const { worktreePath, canonicalWorktreeRoot, relativePath, linkText, toDirectory } = link
    const target = resolve(worktreePath, relativePath)
    try {
      if (
        (await resolveContainedTargetParent(worktreePath, canonicalWorktreeRoot, relativePath, {
          createMissing: true
        })) === null
      ) {
        console.warn(
          `[worktree-symlinks] Not restoring "${relativePath}": parent resolves outside worktree`
        )
        continue
      }
      await symlinkWorktreePath(linkText, target, toDirectory, process.platform)
    } catch (error) {
      if (!hasErrorCode(error, 'EEXIST')) {
        console.error(`[worktree-symlinks] Failed to restore "${target}":`, error)
      }
    }
  }
}
