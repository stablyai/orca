import { constants as fsConstants, lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { normalizeMatchPath } from '../../shared/project/secrets/secret-scope-matching'

const MAX_GIT_METADATA_BYTES = 4096

function normalizeComparablePath(p: string, caseInsensitive: boolean): string {
  const norm = normalizeMatchPath(p)
  return caseInsensitive ? norm.toLowerCase() : norm
}

export function isPathEqualOrDescendant(
  candidate: string,
  root: string,
  caseInsensitive: boolean
): boolean {
  const c = normalizeComparablePath(candidate, caseInsensitive)
  const r = normalizeComparablePath(root, caseInsensitive)
  const prefix = r.endsWith('/') ? r : `${r}/`
  return c === r || c.startsWith(prefix)
}

async function readBoundedRegularTextFile(filePath: string): Promise<string | null> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, flags)
    const st = await handle.stat()
    if (!st.isFile() || st.size <= 0 || st.size > MAX_GIT_METADATA_BYTES) {
      return null
    }
    const buf = Buffer.alloc(st.size)
    let offset = 0
    while (offset < st.size) {
      const { bytesRead } = await handle.read(buf, offset, st.size - offset, offset)
      if (bytesRead <= 0) {
        break
      }
      offset += bytesRead
    }
    return buf.subarray(0, offset).toString('utf8')
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function resolveMemberCommonGitDir(canonicalRoot: string): Promise<string | null> {
  const dotGit = join(canonicalRoot, '.git')
  const dotGitStat = await lstat(dotGit).catch(() => null)
  if (dotGitStat?.isDirectory()) {
    return dotGit
  }
  if (dotGitStat) {
    return null
  }
  // Bare repository: HEAD is a regular file and worktrees/ is a directory directly under canonicalRoot.
  const [headStat, worktreesStat] = await Promise.all([
    lstat(join(canonicalRoot, 'HEAD')).catch(() => null),
    lstat(join(canonicalRoot, 'worktrees')).catch(() => null)
  ])
  if (headStat?.isFile() && worktreesStat?.isDirectory()) {
    return canonicalRoot
  }
  return null
}

/**
 * Verifies whether `canonicalCwd` lies inside a linked git worktree explicitly registered in the
 * `<commonGitDir>/worktrees/<name>/gitdir` registry of any canonical `memberRoots`.
 */
export async function findVerifiedLinkedWorktreeForRoots(
  canonicalCwd: string,
  canonicalMemberRoots: readonly string[],
  caseInsensitive: boolean
): Promise<{ worktreeRoot: string; ownerRoot: string } | null> {
  const seenRoots = new Set<string>()
  for (const memberRoot of canonicalMemberRoots) {
    const key = normalizeComparablePath(memberRoot, caseInsensitive)
    if (seenRoots.has(key)) {
      continue
    }
    seenRoots.add(key)
    const commonGitDir = await resolveMemberCommonGitDir(memberRoot)
    if (!commonGitDir) {
      continue
    }
    const worktreesDir = join(commonGitDir, 'worktrees')
    const entries = await readdir(worktreesDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue
      }
      const adminDir = join(worktreesDir, entry.name)
      const backRaw = await readBoundedRegularTextFile(join(adminDir, 'gitdir'))
      const backTrimmed = backRaw?.trim()
      if (!backTrimmed) {
        continue
      }
      const backGitFile = await realpath(resolve(adminDir, backTrimmed)).catch(() => null)
      if (!backGitFile || basename(backGitFile) !== '.git') {
        continue
      }
      const forwardRaw = await readBoundedRegularTextFile(backGitFile)
      const forwardMatch = forwardRaw?.trim().match(/^gitdir:\s*(.+)$/)
      if (!forwardMatch?.[1]) {
        continue
      }
      const worktreeRoot = dirname(backGitFile)
      const [canonicalForwardAdminDir, canonicalAdminDir] = await Promise.all([
        realpath(resolve(worktreeRoot, forwardMatch[1].trim())).catch(() => null),
        realpath(adminDir).catch(() => null)
      ])
      if (
        !canonicalForwardAdminDir ||
        !canonicalAdminDir ||
        normalizeComparablePath(canonicalForwardAdminDir, caseInsensitive) !==
          normalizeComparablePath(canonicalAdminDir, caseInsensitive)
      ) {
        continue
      }
      if (isPathEqualOrDescendant(canonicalCwd, worktreeRoot, caseInsensitive)) {
        return { worktreeRoot, ownerRoot: memberRoot }
      }
    }
  }
  return null
}
