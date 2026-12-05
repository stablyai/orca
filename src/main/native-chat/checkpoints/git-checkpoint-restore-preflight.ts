import { lstat } from 'node:fs/promises'
import path from 'node:path'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { snapshotDirectoryTree, snapshotPolicyFilesForPath } from './git-checkpoint-file-identity'
import { chunkPathspecs, listLfsFilteredPaths } from './git-checkpoint-lfs-filters'
import {
  isSafeWslHostPosixPath,
  resolveContainedHostTarget
} from './git-checkpoint-path-containment'
import type { ApprovedDirectorySnapshot } from './git-checkpoint-raw-backup'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import { discoverCleanTargetsPreservingLfs } from './git-checkpoint-clean-discovery'
import {
  listCheckpointGitlinkPaths,
  listPopulatedSubmodules
} from './git-checkpoint-restore-inspect'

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

/**
 * Validate path safety (including WSL host-path aliasing) and refuse before mutation if any
 * checkpoint file path is currently occupied by a directory holding ignored files, nested repos, or LFS files.
 */
export async function preflightRestoreTargets(input: {
  target: CheckpointGitTarget
  topLevel: string
  relPaths: readonly string[]
  wslDistro: string | undefined
  longPaths: readonly string[]
  scratchEnv: NodeJS.ProcessEnv
  lfsFilters: readonly string[]
  gitInfoExcludePath?: string | null
}): Promise<Map<string, ApprovedDirectorySnapshot>> {
  const approvedDirs = new Map<string, ApprovedDirectorySnapshot>()
  const collidingDirs: CollidingDirectory[] = []
  const blockingFiles = new Set<string>()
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
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      if (code === 'ENOTDIR') {
        const segments = relPath.split('/')
        let prefix = ''
        for (let i = 0; i + 1 < segments.length; i++) {
          prefix = prefix ? `${prefix}/${segments[i]}` : segments[i]!
          const anc = resolveContainedHostTarget(input.topLevel, prefix, input.wslDistro)
          if (!anc) {
            continue
          }
          const ancIsDir = await lstat(anc.hostPath)
            .then((s) => s.isDirectory())
            .catch(() => true)
          if (!ancIsDir) {
            blockingFiles.add(prefix)
            break
          }
        }
      }
      continue
    }
    if (info.isDirectory()) {
      const [treeSnapshot, policySnapshot] = await Promise.all([
        snapshotDirectoryTree(resolved.hostPath),
        snapshotPolicyFilesForPath(resolved.hostBaseDir, relPath, input.gitInfoExcludePath)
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
  const topTarget: CheckpointGitTarget = {
    ...input.target,
    cwd: input.topLevel,
    ...(input.wslDistro ? { wslDistro: input.wslDistro } : {})
  }
  if (blockingFiles.size > 0) {
    const ancestors = [...blockingFiles]
    const stdin = `${ancestors.join('\0')}\0`
    const ignoredAnc = await runCheckpointGit(
      topTarget,
      ['check-ignore', '--no-index', '-z', '--stdin'],
      {
        stdin,
        allowNonZeroExit: true,
        maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536)
      }
    )
    if (ignoredAnc.exitCode > 1) {
      throw new Error(
        ignoredAnc.stderr.trim() || 'Could not inspect blocking ancestor files before restore.'
      )
    }
    const firstIgnoredAnc = ignoredAnc.stdout.split('\0').find((entry) => entry.length > 0)
    if (firstIgnoredAnc) {
      throw new Error(
        `Cannot restore checkpoint: ignored file "${firstIgnoredAnc}" blocks a checkpoint directory and would be permanently deleted.`
      )
    }
    if (input.lfsFilters.length > 0) {
      const lfsAnc = await listLfsFilteredPaths(topTarget, ancestors, input.lfsFilters, {
        env: input.scratchEnv
      })
      const firstLfsAnc = [...lfsAnc][0]
      if (firstLfsAnc) {
        throw new Error(
          `Cannot restore checkpoint: Git LFS file "${firstLfsAnc}" blocks a checkpoint directory and would be permanently deleted.`
        )
      }
    }
  }
  if (collidingDirs.length === 0) {
    return approvedDirs
  }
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
    const ignoredEntry = ignored.stdout.split('\0').find((entry) => entry.length > 0)
    if (ignoredEntry) {
      const owner = findOwnerDirectory(collidingDirs, ignoredEntry)
      throw new Error(
        `Cannot restore checkpoint: directory "${owner}" contains ignored files that would be permanently deleted.`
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
    const nestedRepo = untrackedEntries.find((entry) => entry.endsWith('/'))
    if (nestedRepo) {
      const owner = findOwnerDirectory(collidingDirs, nestedRepo)
      throw new Error(
        `Cannot restore checkpoint: directory "${owner}" contains a nested Git repository that would be lost.`
      )
    }
    if (untrackedEntries.length > 0 && input.lfsFilters.length > 0) {
      const lfsInside = await listLfsFilteredPaths(topTarget, untrackedEntries, input.lfsFilters, {
        env: input.scratchEnv
      })
      const firstLfs = [...lfsInside][0]
      if (firstLfs) {
        const owner = findOwnerDirectory(collidingDirs, firstLfs)
        throw new Error(
          `Cannot restore checkpoint: directory "${owner}" contains Git LFS files that would be lost.`
        )
      }
    }
  }
  for (const dir of collidingDirs) {
    const [afterSnapshot, afterPolicy] = await Promise.all([
      snapshotDirectoryTree(dir.hostPath),
      snapshotPolicyFilesForPath(dir.hostRoot, dir.relPath, input.gitInfoExcludePath)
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
      gitInfoExcludePath: input.gitInfoExcludePath
    })
  }
  return approvedDirs
}

/** On WSL with host-side moves/deletions, verify expanded clean targets have safe Windows-host paths before mutating disk. */
export async function preflightWslCleanPaths(
  target: CheckpointGitTarget,
  longPaths: readonly string[],
  env: NodeJS.ProcessEnv,
  wslDistro: string,
  lfsFilters: readonly string[],
  protectedLfsPaths?: Set<string>
): Promise<string[]> {
  const { attrPaths } = await discoverCleanTargetsPreservingLfs({
    target,
    longPaths,
    env,
    wslDistro,
    lfsFilters,
    ...(protectedLfsPaths ? { protectedLfsPaths } : {}),
    validateHostPaths: true
  })
  return attrPaths
}

/** Preflight every expected submodule checkpoint ref and WSL path safety before mutating any parent files. */
export async function preflightSubmoduleCheckpoints(
  target: CheckpointGitTarget,
  commitOid: string,
  checkpointRef: string
): Promise<{ cwd: string; required: boolean }[]> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const [submodules, expectedGitlinks] = await Promise.all([
    listPopulatedSubmodules(target),
    listCheckpointGitlinkPaths(target, commitOid)
  ])
  const allSubmodules = new Set([...submodules, ...expectedGitlinks])
  const submodulesToRestore: { cwd: string; required: boolean }[] = []
  for (const subCwd of allSubmodules) {
    if (wslDistro && subCwd.startsWith('/') && !isSafeWslHostPosixPath(subCwd)) {
      throw new Error(`Cannot restore checkpoint: unsafe WSL submodule path "${subCwd}".`)
    }
    const required = expectedGitlinks.has(subCwd)
    const hasRef = await resolveCheckpointCommit({ ...target, cwd: subCwd }, checkpointRef)
      .then((oid) => oid !== null)
      .catch(() => false)
    if (required && !hasRef) {
      throw new Error(`Missing submodule checkpoint ref for ${subCwd}`)
    }
    if (hasRef) {
      submodulesToRestore.push({ cwd: subCwd, required })
    }
  }
  return submodulesToRestore
}
