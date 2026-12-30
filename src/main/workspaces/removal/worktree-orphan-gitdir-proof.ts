import type { posix } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import {
  areResolvedPathsEqual,
  canonicalOwnerPathsEqual,
  isDirectWorktreeAdmin
} from '../catalog/worktree-owner-path-equivalence'

type PathOps = typeof posix
export type StatPath = (path: string) => Promise<unknown>
export type ReadPath = (path: string) => Promise<unknown>

// Only owning-layout discovery follows links; candidate and admin-entry proof do not.
export type WorktreeProofAccess = {
  statPath: StatPath
  layoutStatPath: StatPath
  readPath: ReadPath
  realPath: (path: string) => Promise<string>
}

export async function gitFileProvesOrphanedWorktreeDirectory(args: {
  gitFilePath: string
  worktreePath: string
  repoPath: string
  pathOps: PathOps
  access: WorktreeProofAccess
  requireAdminBacklink?: boolean
}): Promise<boolean> {
  try {
    const gitEntry = await args.access.statPath(args.gitFilePath)
    if (!isGitFileStat(gitEntry)) {
      return false
    }
    const gitFileContents = readFileResultToText(await args.access.readPath(args.gitFilePath))
    return gitFileContents
      ? await gitFilePointsAtRepoWorktree({
          contents: gitFileContents,
          worktreePath: args.worktreePath,
          repoPath: args.repoPath,
          pathOps: args.pathOps,
          access: args.access,
          requireAdminBacklink: args.requireAdminBacklink
        })
      : false
  } catch {
    return false
  }
}

function isGitFileStat(stat: unknown): boolean {
  const fileStat =
    stat && typeof stat === 'object' ? (stat as { isFile?: () => boolean; type?: unknown }) : null
  return !!fileStat && (fileStat.isFile?.() === true || fileStat.type === 'file')
}

function readFileResultToText(result: unknown): string | null {
  if (typeof result === 'string') {
    return result
  }
  if (Buffer.isBuffer(result)) {
    return result.toString('utf8')
  }
  if (result instanceof Uint8Array) {
    return Buffer.from(result).toString('utf8')
  }
  if (!result || typeof result !== 'object') {
    return null
  }
  const remoteRead = result as { content?: unknown; isBinary?: unknown }
  if (remoteRead.isBinary === true || typeof remoteRead.content !== 'string') {
    return null
  }
  return remoteRead.content
}

function resolveGitdirPath(gitdirPath: string, basePath: string, pathOps: PathOps): string {
  return pathOps.isAbsolute(gitdirPath)
    ? pathOps.resolve(gitdirPath)
    : pathOps.resolve(basePath, gitdirPath)
}

async function readProvenRepoWorktreesPath(
  repoPath: string,
  pathOps: PathOps,
  access: WorktreeProofAccess
): Promise<string | null> {
  // Why: a project saved as a folder inside its checkout lists worktrees through Git, which finds
  // the repository by walking up; the proof must look where Git looked.
  let ownerRoot = repoPath
  let owner = await readOwningGitLayout(ownerRoot, pathOps, access)
  if (!owner.common && !owner.dotGitSeen) {
    // Git cannot start from a path that is not a folder.
    if (!isDirectoryStat(await access.layoutStatPath(repoPath))) {
      return null
    }
    // Git walks up from the folder's real location, never through a link's own parents.
    ownerRoot = await access.realPath(repoPath)
  }
  while (!owner.common) {
    const parent = pathOps.dirname(ownerRoot)
    // Like Git, stop at the nearest `.git` even when it is unusable, and at the filesystem root.
    if (owner.dotGitSeen || parent === ownerRoot) {
      return null
    }
    ownerRoot = parent
    owner = await readOwningGitLayout(ownerRoot, pathOps, access)
  }
  const worktrees = pathOps.join(owner.common, 'worktrees')
  if (
    owner.owningGitDir &&
    (await isDirectWorktreeAdmin(owner.owningGitDir, worktrees, pathOps, access)) &&
    !(await repoGitdirIsLinkedWorktreeAdminEntry(owner.owningGitDir, ownerRoot, pathOps, access))
  ) {
    return null
  }
  return worktrees
}

export function isDirectoryStat(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') {
    return false
  }
  return (
    ('isDirectory' in entry &&
      typeof entry.isDirectory === 'function' &&
      entry.isDirectory() === true) ||
    ('type' in entry && entry.type === 'directory')
  )
}

/** `common` is null when `root` has no usable layout; `dotGitSeen` tells an unusable `.git` from none. Unknown reads throw. */
async function readOwningGitLayout(
  root: string,
  pathOps: PathOps,
  access: WorktreeProofAccess
): Promise<{ common: string | null; owningGitDir: string | null; dotGitSeen: boolean }> {
  let owningGitDir: string | null = null
  let dotGitSeen = false
  const common = await resolveGitCommonDirectory(
    root,
    {},
    {
      // Only `<root>/.git` is ever statted here.
      statPath: async (file) => {
        const entry = await access.layoutStatPath(file)
        dotGitSeen = true
        return {
          isFile: () => isGitFileStat(entry),
          isDirectory: () => isDirectoryStat(entry)
        }
      },
      readPath: async (file) => {
        try {
          const text = readFileResultToText(await access.readPath(file))
          if (text === null) {
            throw new Error('Cannot read Git metadata')
          }
          return text
        } catch (error) {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        }
      },
      join: pathOps.join,
      resolvePath: (base, pointer) => resolveGitdirPath(pointer, base, pathOps),
      parseMarker: (contents) => {
        const marker = parseGitdirPath(contents)
        owningGitDir = marker ? resolveGitdirPath(marker, root, pathOps) : null
        return marker
      },
      isMissing: isDefinitiveAbsence
    }
  )
  return { common, owningGitDir, dotGitSeen }
}

async function repoGitdirIsLinkedWorktreeAdminEntry(
  resolvedRepoGitdirPath: string,
  repoPath: string,
  pathOps: PathOps,
  access: WorktreeProofAccess
): Promise<boolean> {
  const adminGitdirPath = pathOps.join(resolvedRepoGitdirPath, 'gitdir')
  try {
    const adminGitdirContents = readFileResultToText(await access.readPath(adminGitdirPath))
    const repoGitPath = adminGitdirContents ? parseFirstLinePath(adminGitdirContents) : null
    if (!repoGitPath) {
      return false
    }
    const resolvedRepoGitPath = resolveGitdirPath(repoGitPath, resolvedRepoGitdirPath, pathOps)
    const resolvedExpectedGitPath = pathOps.resolve(repoPath, '.git')
    // A linked parent must prove its own backlink before supplying this namespace.
    return (
      areResolvedPathsEqual(resolvedRepoGitPath, resolvedExpectedGitPath, pathOps) ||
      (await canonicalOwnerPathsEqual(
        resolvedRepoGitPath,
        resolvedExpectedGitPath,
        pathOps,
        access
      ))
    )
  } catch {
    return false
  }
}

type GitFileCheck = {
  contents: string
  worktreePath: string
  repoPath: string
  pathOps: PathOps
  access: WorktreeProofAccess
  requireAdminBacklink?: boolean
}

async function gitFilePointsAtRepoWorktree({
  contents,
  worktreePath,
  repoPath,
  pathOps,
  access,
  requireAdminBacklink
}: GitFileCheck): Promise<boolean> {
  const gitdirPath = parseGitdirPath(contents)
  if (!gitdirPath) {
    return false
  }
  const resolvedGitdirPath = resolveGitdirPath(gitdirPath, worktreePath, pathOps)
  const repoWorktreesPath = await readProvenRepoWorktreesPath(repoPath, pathOps, access)
  if (
    !repoWorktreesPath ||
    !(await isDirectWorktreeAdmin(resolvedGitdirPath, repoWorktreesPath, pathOps, access))
  ) {
    return false
  }
  return adminGitdirPointsAtCandidate(
    resolvedGitdirPath,
    worktreePath,
    pathOps,
    requireAdminBacklink ? undefined : access.statPath,
    access.readPath
  )
}

async function adminGitdirPointsAtCandidate(
  resolvedGitdirPath: string,
  worktreePath: string,
  pathOps: PathOps,
  statPath: StatPath | undefined,
  readPath: ReadPath
): Promise<boolean> {
  const adminGitdirPath = pathOps.join(resolvedGitdirPath, 'gitdir')
  try {
    const adminGitdirContents = readFileResultToText(await readPath(adminGitdirPath))
    const candidateGitPath = adminGitdirContents ? parseFirstLinePath(adminGitdirContents) : null
    if (!candidateGitPath) {
      return false
    }
    const resolvedCandidateGitPath = resolveGitdirPath(
      candidateGitPath,
      resolvedGitdirPath,
      pathOps
    )
    const resolvedExpectedGitPath = pathOps.resolve(worktreePath, '.git')
    // A copied .git file can name another checkout; verify the admin entry's backlink.
    return areResolvedPathsEqual(resolvedCandidateGitPath, resolvedExpectedGitPath, pathOps)
  } catch (error) {
    if (!statPath || !isDefinitiveAbsence(error)) {
      return false
    }
    try {
      await statPath(resolvedGitdirPath)
      return false
    } catch (statError) {
      return isDefinitiveAbsence(statError)
    }
  }
}

function parseGitdirPath(contents: string): string | null {
  const dir = parseGitdirMarkerPayload(contents.split('\n', 1)[0]!.trimStart())
  // Trimming Unicode padding could prove ownership against a different directory.
  return dir && dir === dir.trim() && !dir.includes('\0') && !/[\r\u2028\u2029]/.test(dir)
    ? dir
    : null
}

function parseFirstLinePath(contents: string): string | null {
  const firstLine = contents.split(/\r?\n/, 1)[0]?.trim()
  return firstLine || null
}
