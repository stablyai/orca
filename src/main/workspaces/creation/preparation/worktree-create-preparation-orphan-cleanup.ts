import { join, posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath
} from '../../../../shared/git/metadata/git-metadata-path'
import {
  parseWorktreePreparationPathOwnerPid,
  WORKTREE_CREATE_PREPARATION_DIRECTORY
} from '../../../../shared/worktree/creation/create-preparation'
import {
  lstatBigInt,
  readdir,
  readUtf8File,
  realpath
} from '../../../filesystem/asar-transparent-fs'
import { removeHostTree, toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { canonicalWorktreePath } from '../../../git/worktrees/catalog/worktree-path-comparison'
import {
  getErrorCode,
  gitExecOptions,
  type AddWorktreeOptions
} from '../../../git/worktrees/worktree-operation-options'
import type { PreparationOwnerProbe } from './worktree-create-preparation-stale-cleanup'

const MAX_GITDIR_MARKER_BYTES = 4096n

async function canonicalHostKey(targetPath: string): Promise<string> {
  const hostPath = toHostFilesystemPath(targetPath)
  const resolved = await realpath(hostPath).catch(() => targetPath)
  return canonicalWorktreePath(resolved)
}

async function resolveCanonicalRepoCommonDir(
  repoPath: string,
  options: AddWorktreeOptions
): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--git-common-dir'],
      gitExecOptions(repoPath, options)
    )
    const resolved = resolveGitMetadataPath(repoPath, stdout, options)
    if (!resolved) {
      return null
    }
    return await canonicalHostKey(resolved)
  } catch {
    return null
  }
}

async function isPathMissing(targetPath: string): Promise<boolean> {
  try {
    await lstatBigInt(toHostFilesystemPath(targetPath))
    return false
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
  }
}

async function isMissingWorktreeAdminUnderCommonDir(
  pointedAdmin: string,
  canonicalCommonDir: string
): Promise<boolean> {
  const pathApi = isWindowsAbsolutePathLike(pointedAdmin) ? win32 : posix
  const adminName = pathApi.basename(pointedAdmin)
  const worktreesDir = pathApi.dirname(pointedAdmin)
  const worktreesDirName = pathApi.basename(worktreesDir)
  const validWorktreesSegment = isWindowsAbsolutePathLike(pointedAdmin)
    ? worktreesDirName.toLowerCase() === 'worktrees'
    : worktreesDirName === 'worktrees'
  if (!adminName || adminName === '.' || adminName === '..' || !validWorktreesSegment) {
    return false
  }
  const commonParent = pathApi.dirname(worktreesDir)
  if ((await canonicalHostKey(commonParent)) !== canonicalCommonDir) {
    return false
  }
  return await isPathMissing(pointedAdmin)
}

async function readOrphanedPreparationAdminTarget(
  entryWorktreePath: string,
  hostEntryPath: string,
  canonicalCommonDir: string,
  options: AddWorktreeOptions
): Promise<string | null> {
  const gitFilePath = toHostFilesystemPath(join(hostEntryPath, '.git'))
  let gitStat
  try {
    gitStat = await lstatBigInt(gitFilePath)
  } catch {
    return null
  }
  if (!gitStat.isFile() || gitStat.isSymbolicLink() || gitStat.size > MAX_GITDIR_MARKER_BYTES) {
    return null
  }
  let content: string
  try {
    content = await readUtf8File(gitFilePath)
  } catch {
    return null
  }
  const marker = parseGitdirMarkerPayload(content)
  if (!marker) {
    return null
  }
  const pointedAdmin = resolveGitMetadataPath(entryWorktreePath, marker, options)
  if (!pointedAdmin) {
    return null
  }
  return (await isMissingWorktreeAdminUnderCommonDir(pointedAdmin, canonicalCommonDir))
    ? pointedAdmin
    : null
}

/** Reclaims dead-PID `.orca-preparing/<pid>-<uuid>` directories whose Git admin registration is gone. */
export async function reclaimOrphanedPreparationDirectories(
  repoPath: string,
  workspaceRoot: string,
  registeredWorktrees: readonly { path: string }[],
  options: AddWorktreeOptions,
  probe: PreparationOwnerProbe
): Promise<void> {
  // Bare PIDs in directory names only prove exit when no other host shares the repo disk.
  if (!options.wslDistro && !probe.repoIsOnLocalDisk(repoPath)) {
    return
  }
  const pathApi = isWindowsAbsolutePathLike(workspaceRoot) ? win32 : posix
  const preparationRoot = pathApi.join(workspaceRoot, WORKTREE_CREATE_PREPARATION_DIRECTORY)
  const hostPrepRoot = resolveWorktreeHostPath(preparationRoot, options)
  if (!hostPrepRoot) {
    return
  }
  let prepRootStat
  try {
    prepRootStat = await lstatBigInt(toHostFilesystemPath(hostPrepRoot))
  } catch {
    return
  }
  if (!prepRootStat.isDirectory() || prepRootStat.isSymbolicLink()) {
    return
  }
  const canonicalCommonDir = await resolveCanonicalRepoCommonDir(repoPath, options)
  if (!canonicalCommonDir) {
    return
  }

  const registeredKeys = new Set<string>()
  for (const worktree of registeredWorktrees) {
    const hostPath = resolveWorktreeHostPath(worktree.path, options)
    if (hostPath) {
      registeredKeys.add(await canonicalHostKey(hostPath))
    }
  }

  let entries: string[]
  try {
    entries = await readdir(toHostFilesystemPath(hostPrepRoot))
  } catch {
    return
  }

  for (const entryName of entries) {
    options.signal?.throwIfAborted()
    const entryWorktreePath = pathApi.join(preparationRoot, entryName)
    const pathOwnerPid = parseWorktreePreparationPathOwnerPid(entryWorktreePath)
    if (!pathOwnerPid || probe.isProcessAlive(pathOwnerPid)) {
      continue
    }
    const hostEntryPath = resolveWorktreeHostPath(entryWorktreePath, options)
    if (!hostEntryPath) {
      continue
    }
    let entryStat
    try {
      entryStat = await lstatBigInt(toHostFilesystemPath(hostEntryPath))
    } catch {
      continue
    }
    if (!entryStat.isDirectory() || entryStat.isSymbolicLink()) {
      continue
    }
    if (registeredKeys.has(await canonicalHostKey(hostEntryPath))) {
      continue
    }
    const missingAdminPath = await readOrphanedPreparationAdminTarget(
      entryWorktreePath,
      hostEntryPath,
      canonicalCommonDir,
      options
    )
    if (!missingAdminPath) {
      continue
    }
    const verifyUnchanged = async (): Promise<boolean> => {
      try {
        const current = await lstatBigInt(toHostFilesystemPath(hostEntryPath))
        if (
          !current.isDirectory() ||
          current.isSymbolicLink() ||
          current.dev !== entryStat.dev ||
          current.ino !== entryStat.ino
        ) {
          return false
        }
        return await isPathMissing(missingAdminPath)
      } catch {
        return false
      }
    }
    if (!(await verifyUnchanged())) {
      continue
    }
    await removeHostTree(hostEntryPath, {
      signal: options.signal,
      beforeAttempt: verifyUnchanged
    }).catch(() => {})
  }
}
