import { lstat } from 'node:fs/promises'
import path from 'node:path'
import {
  type BlockingAncestor,
  createBlockingAncestorFinder,
  refuseIgnoredBlockingAncestors
} from './git-checkpoint-blocking-ancestor'
import type { FindOlderFiles } from './git-checkpoint-clean-older-files'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { snapshotDirectoryTree, snapshotPolicyFilesForPath } from './git-checkpoint-file-identity'
import { chunkPathspecs, listUnionLfsFilteredPaths } from './git-checkpoint-lfs-filters'
import {
  isSafeWslHostPosixPath,
  resolveContainedHostTarget,
  toHostFsPath
} from './git-checkpoint-path-containment'
import type { ApprovedDirectorySnapshot } from './git-checkpoint-raw-backup'
import { isLocalLinkedWorktree, resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import {
  listCheckpointGitlinkPaths,
  listCheckpointSubmodulePaths,
  listPopulatedSubmodules
} from './git-checkpoint-restore-inspect'
import { hasErrorCode, isFileMissing } from '#shared/errors/errno-code'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

type CollidingDirectory = {
  relPath: string
  hostPath: string
  hostRoot: string
  identity: string
  treeSnapshot: string
  policySnapshot: string
}

function findOwnerDirectory(dirs: readonly CollidingDirectory[], reportedPath: string): string {
  const normalized = reportedPath.replace(/\/+$/, '')
  for (const dir of dirs) {
    if (normalized === dir.relPath || normalized.startsWith(`${dir.relPath}/`)) {
      return dir.relPath
    }
  }
  return normalized
}

async function hasGitEntry(hostDirPath: string): Promise<boolean> {
  return lstat(path.join(hostDirPath, '.git')).then(
    () => true,
    () => false
  )
}

type PreflightInput = {
  target: CheckpointGitTarget
  topLevel: string
  relPaths: readonly string[]
  wslDistro: string | undefined
  longPaths: readonly string[]
  scratchEnv: NodeJS.ProcessEnv
  lfsFilters: readonly string[]
  liveAttrsEnv?: NodeJS.ProcessEnv
  liveAttrsGitArgs?: readonly string[]
  syncLiveAttributes?: (attrPathsFromTop: readonly string[]) => Promise<void>
  gitInfoExcludePath?: string | null
  extraPolicyFiles?: readonly string[]
  findOlderFiles?: FindOlderFiles
}

/** Finds checkpoint file paths that a folder now occupies, and those a file may block further up. */
async function findObstructedPaths(
  input: PreflightInput
): Promise<{ collidingDirs: CollidingDirectory[]; possiblyBlockedPaths: string[] }> {
  const collidingDirs: CollidingDirectory[] = []
  const possiblyBlockedPaths: string[] = []
  const seen = new Set<string>()
  for (const relPath of input.relPaths) {
    if (seen.has(relPath)) {
      continue
    }
    seen.add(relPath)
    const resolved = resolveContainedHostTarget(input.topLevel, relPath, input.wslDistro)
    if (!resolved) {
      throw new Error(`Cannot restore checkpoint: unsafe or out-of-workspace path "${relPath}".`)
    }
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(resolved.hostPath, { bigint: true })
    } catch (error) {
      // Windows lstat reports a path under a file as ENOENT, never ENOTDIR.
      if (
        hasErrorCode(error, 'ENOTDIR') ||
        (isFileMissing(error) && process.platform === 'win32')
      ) {
        possiblyBlockedPaths.push(relPath)
      }
      continue
    }
    if (info.isDirectory()) {
      const [treeSnapshot, policySnapshot] = await Promise.all([
        snapshotDirectoryTree(resolved.hostPath),
        snapshotPolicyFilesForPath(
          resolved.hostBaseDir,
          relPath,
          input.gitInfoExcludePath,
          input.extraPolicyFiles
        )
      ])
      if (!treeSnapshot) {
        throw new Error(`Could not inspect colliding directory before restore: ${relPath}`)
      }
      if (treeSnapshot.hasBareGitRepo) {
        throw new Error(
          `Cannot restore checkpoint: directory "${relPath}" contains a bare Git repository that would be lost.`
        )
      }
      collidingDirs.push({
        relPath,
        hostPath: resolved.hostPath,
        hostRoot: resolved.hostBaseDir,
        identity: `${info.dev}:${info.ino}`,
        treeSnapshot: treeSnapshot.digest,
        policySnapshot
      })
    }
  }
  return { collidingDirs, possiblyBlockedPaths }
}

function listLfsPaths(
  input: PreflightInput,
  target: CheckpointGitTarget,
  paths: readonly string[]
): Promise<Set<string>> {
  return listUnionLfsFilteredPaths({
    target,
    paths,
    lfsFilters: input.lfsFilters,
    env: input.scratchEnv,
    liveAttrsEnv: input.liveAttrsEnv,
    liveAttrsGitArgs: input.liveAttrsGitArgs,
    syncLiveAttributes: input.syncLiveAttributes
  })
}

/** Refuses when a file standing where the checkpoint needs a folder could not be brought back. */
async function refuseUnrecoverableBlockingFiles(
  input: PreflightInput,
  topTarget: CheckpointGitTarget,
  possiblyBlockedPaths: readonly string[]
): Promise<void> {
  const findBlockingAncestor = createBlockingAncestorFinder(
    input.topLevel,
    input.wslDistro,
    process.platform === 'win32' && !input.wslDistro
  )
  const blockingFiles = new Map<string, BlockingAncestor>()
  for (const relPath of possiblyBlockedPaths) {
    const blocking = await findBlockingAncestor(relPath)
    if (blocking) {
      blockingFiles.set(blocking.path, blocking)
    }
  }
  if (blockingFiles.size > 0) {
    const deletableAncestors = await refuseIgnoredBlockingAncestors(
      topTarget,
      [...blockingFiles.values()],
      input.findOlderFiles
    )
    if (input.lfsFilters.length > 0 && deletableAncestors.length > 0) {
      const firstLfsAnc = [...(await listLfsPaths(input, topTarget, deletableAncestors))][0]
      if (firstLfsAnc) {
        throw new Error(
          `Cannot restore checkpoint: Git LFS file "${firstLfsAnc}" blocks a checkpoint directory and would be permanently deleted.`
        )
      }
    }
  }
}

/** Refuses when a folder in the way holds anything the restore could not bring back. */
async function refuseUnrecoverableDirectories(
  input: PreflightInput,
  topTarget: CheckpointGitTarget,
  collidingDirs: readonly CollidingDirectory[]
): Promise<void> {
  for (const dir of collidingDirs) {
    if (await hasGitEntry(dir.hostPath)) {
      throw new Error(
        `Cannot restore checkpoint: directory "${dir.relPath}" is a Git repository that would be lost.`
      )
    }
  }
  const chunks = chunkPathspecs(collidingDirs.map((dir) => `:(top,literal)${dir.relPath}`))
  for (const pathspecs of chunks) {
    const ignored = await runCheckpointGit(
      topTarget,
      [
        ...input.longPaths,
        'ls-files',
        '--others',
        '--ignored',
        '--exclude-standard',
        '--directory',
        '-z',
        '--',
        ...pathspecs
      ],
      { env: input.scratchEnv, allowNonZeroExit: true, maxBuffer: LIST_MAX_BUFFER }
    )
    if (ignored.exitCode !== 0) {
      throw new Error(
        ignored.stderr.trim() ||
          'Could not inspect ignored files in colliding directories before restore.'
      )
    }
    const untracked = await runCheckpointGit(
      topTarget,
      [...input.longPaths, 'ls-files', '--others', '--exclude-standard', '-z', '--', ...pathspecs],
      { env: input.scratchEnv, allowNonZeroExit: true, maxBuffer: LIST_MAX_BUFFER }
    )
    if (untracked.exitCode !== 0) {
      throw new Error(
        untracked.stderr.trim() || 'Could not inspect colliding directories before restore.'
      )
    }
    const untrackedEntries = untracked.stdout.split('\0').filter((entry) => entry.length > 0)
    const [olderEntry] = (await input.findOlderFiles?.(untrackedEntries)) ?? []
    const ignoredEntry = ignored.stdout.split('\0').find(Boolean) ?? olderEntry
    if (ignoredEntry) {
      throw new Error(
        `Cannot restore checkpoint: directory "${findOwnerDirectory(collidingDirs, ignoredEntry)}" contains ignored files that would be permanently deleted.`
      )
    }
    const nestedRepo = untrackedEntries.find((entry) => entry.endsWith('/'))
    if (nestedRepo) {
      const owner = findOwnerDirectory(collidingDirs, nestedRepo)
      throw new Error(
        `Cannot restore checkpoint: directory "${owner}" contains a nested Git repository that would be lost.`
      )
    }
    if (untrackedEntries.length > 0 && input.lfsFilters.length > 0) {
      const firstLfs = [...(await listLfsPaths(input, topTarget, untrackedEntries))][0]
      if (firstLfs) {
        const owner = findOwnerDirectory(collidingDirs, firstLfs)
        throw new Error(
          `Cannot restore checkpoint: directory "${owner}" contains Git LFS files that would be lost.`
        )
      }
    }
  }
}

/** Approves the folders for removal, as long as none changed since the first look. */
async function approveUnchangedDirectories(
  input: PreflightInput,
  collidingDirs: readonly CollidingDirectory[]
): Promise<Map<string, ApprovedDirectorySnapshot>> {
  const approvedDirs = new Map<string, ApprovedDirectorySnapshot>()
  for (const dir of collidingDirs) {
    const [afterSnapshot, afterPolicy] = await Promise.all([
      snapshotDirectoryTree(dir.hostPath),
      snapshotPolicyFilesForPath(
        dir.hostRoot,
        dir.relPath,
        input.gitInfoExcludePath,
        input.extraPolicyFiles
      )
    ])
    if (
      !afterSnapshot ||
      afterSnapshot.hasBareGitRepo ||
      afterSnapshot.digest !== dir.treeSnapshot ||
      afterPolicy !== dir.policySnapshot
    ) {
      throw new Error(
        `Cannot restore checkpoint: colliding directory "${dir.relPath}" changed during preflight inspection.`
      )
    }
    approvedDirs.set(dir.hostPath, {
      rootIdentity: dir.identity,
      treeSnapshot: dir.treeSnapshot,
      policySnapshot: dir.policySnapshot,
      gitInfoExcludePath: input.gitInfoExcludePath,
      ...(input.extraPolicyFiles?.length ? { extraPolicyFiles: input.extraPolicyFiles } : {})
    })
  }
  return approvedDirs
}

/**
 * Validate path safety (including WSL host-path aliasing) and refuse before mutation if any
 * checkpoint file path is currently occupied by a directory holding files that were ignored at the
 * checkpoint or are now, nested repos, or LFS files.
 */
export async function preflightRestoreTargets(
  input: PreflightInput
): Promise<Map<string, ApprovedDirectorySnapshot>> {
  const { collidingDirs, possiblyBlockedPaths } = await findObstructedPaths(input)
  const topTarget: CheckpointGitTarget = {
    ...input.target,
    cwd: input.topLevel,
    ...(input.wslDistro ? { wslDistro: input.wslDistro } : {})
  }
  // Look up ancestors after the snapshot loop so the refusal sees their current kinds.
  await refuseUnrecoverableBlockingFiles(input, topTarget, possiblyBlockedPaths)
  if (collidingDirs.length > 0) {
    await refuseUnrecoverableDirectories(input, topTarget, collidingDirs)
  }
  return approveUnchangedDirectories(input, collidingDirs)
}

/** Preflight every expected submodule checkpoint ref and WSL path safety before mutating any parent files. */
export async function preflightSubmoduleCheckpoints(
  target: CheckpointGitTarget,
  commitOid: string,
  checkpointRef: string
): Promise<{ cwd: string; required: boolean; commitOid: string }[]> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const [submodules, expectedGitlinks] = await Promise.all([
    listPopulatedSubmodules(target),
    listCheckpointGitlinkPaths(target, commitOid)
  ])
  const allSubmodules = new Set([...submodules, ...expectedGitlinks])
  const submodulesToRestore: { cwd: string; required: boolean; commitOid: string }[] = []
  let checkpointSubmodules: Promise<Set<string> | null> | undefined
  for (const subCwd of allSubmodules) {
    if (wslDistro && subCwd.startsWith('/') && !isSafeWslHostPosixPath(subCwd)) {
      throw new Error(`Cannot restore checkpoint: unsafe WSL submodule path "${subCwd}".`)
    }
    const required = expectedGitlinks.has(subCwd)
    const subCommitOid = await resolveCheckpointCommit(
      { ...target, cwd: subCwd },
      checkpointRef
    ).catch(() => null)
    if (required && !subCommitOid) {
      // Capture takes a checkpoint inside submodules only, so any other nested repository has none.
      checkpointSubmodules ??= listCheckpointSubmodulePaths(target, commitOid)
      if ((await checkpointSubmodules)?.has(subCwd) === false) {
        continue
      }
      throw new Error(`Missing submodule checkpoint ref for ${subCwd}`)
    }
    // Nested worktrees share the superproject's refs, so this is its checkpoint, not theirs.
    if (!subCommitOid || subCommitOid === commitOid) {
      continue
    }
    submodulesToRestore.push({ cwd: subCwd, required, commitOid: subCommitOid })
  }
  // Likewise a submodule's worktree elsewhere resolves that submodule's checkpoint, not its own.
  const nestedWorktrees = new Set<string>()
  for (const { cwd, commitOid: subCommitOid } of submodulesToRestore) {
    const sharesCheckpoint = submodulesToRestore.some(
      (other) => other.cwd !== cwd && other.commitOid === subCommitOid
    )
    // Two submodules can also share a commit, so check the Git dir.
    const hostCwd = cwd.startsWith('/') ? toHostFsPath(cwd, wslDistro) : cwd
    if (sharesCheckpoint && !submodules.includes(cwd) && (await isLocalLinkedWorktree(hostCwd))) {
      nestedWorktrees.add(cwd)
    }
  }
  return submodulesToRestore.filter((sub) => !nestedWorktrees.has(sub.cwd))
}
