import { lstat, readlink, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { RolloutName } from './codex-rollout-names'

/** Orca's homes to delete in, and roots (the user's import folder) no deletion may reach. */
export type RolloutHomes = { homes: readonly string[]; protectedRoots: readonly string[] }

/**
 * A protected root as seen from one rollout: the dev:ino of the root and of the folders that hold
 * this rollout in it, or, on a filesystem that gives the root no inode, its real path. A root in WSL
 * is never read, and stands for its whole distro.
 */
export type ProtectedRoot = { folderIds: ReadonlySet<string>; inodelessRealPath: string | null }

/** Null when absent; a folder that can't be resolved for another reason throws. */
async function realpathUnlessAbsent(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** A folder's dev:ino, null when absent or when the filesystem gives no inode to tell folders apart. */
async function folderId(path: string): Promise<string | null> {
  try {
    const entry = await stat(path, { bigint: true })
    return entry.ino === 0n ? null : `${entry.dev}:${entry.ino}`
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** The root of the WSL distro a Windows path is in (`\\?\UNC\` spellings too); null for any other. */
export function wslDistroRoot(path: string): string | null {
  const distro = wslDistroForPath(path.replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, '\\\\'))
  return distro ? `\\\\wsl.localhost\\${distro}` : null
}

function ancestorPaths(path: string): string[] {
  const out: string[] = []
  for (let cur = path; ; cur = dirname(cur)) {
    out.push(cur)
    if (dirname(cur) === cur) {
      return out
    }
  }
}

async function hasWslSymlinkSegment(path: string, depth = 0): Promise<boolean> {
  if (depth >= 8) {
    return true
  }
  const chain = ancestorPaths(path).toReversed()
  const walk = async (index: number): Promise<boolean> => {
    if (index >= chain.length) {
      return false
    }
    const seg = chain[index]
    const rawTarget = await readlink(seg).catch(() => null)
    if (rawTarget !== null) {
      const normalized = rawTarget
        .replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, '\\\\')
        .replace(/^[\\/]{2}[?.][\\/]/, '')
      if (wslDistroRoot(rawTarget) || wslDistroRoot(normalized)) {
        return true
      }
      const next = resolve(dirname(seg), normalized)
      if (wslDistroRoot(next) || (await hasWslSymlinkSegment(next, depth + 1))) {
        return true
      }
    }
    return walk(index + 1)
  }
  return walk(0)
}

/** Resolves `path` without touching WSL (pre-checks `path` and every symlink segment). */
export async function safeRealpathOutsideWsl(
  path: string
): Promise<{ kind: 'ok'; realPath: string } | { kind: 'absent' } | { kind: 'blocked' }> {
  if (wslDistroRoot(path) || (await hasWslSymlinkSegment(path))) {
    return { kind: 'blocked' }
  }
  const realPath = await realpathUnlessAbsent(path).catch(() => false as const)
  if (realPath === false) {
    return { kind: 'blocked' }
  }
  if (realPath === null) {
    return { kind: 'absent' }
  }
  return wslDistroRoot(realPath) ? { kind: 'blocked' } : { kind: 'ok', realPath }
}

/** Verifies `path` (and its target if present) stays outside WSL and `protectedRoots`. */
export async function isPathSafeOutsideProtectedRoots(
  path: string,
  protectedRoots: readonly ProtectedRoot[]
): Promise<{ safe: boolean; exists: boolean; realPath: string | null }> {
  const resolved = await safeRealpathOutsideWsl(path)
  if (resolved.kind === 'blocked') {
    return { safe: false, exists: true, realPath: null }
  }
  if (resolved.kind === 'absent') {
    const dangling = await lstat(path).then(
      () => true,
      (e: unknown) => !isDefinitiveAbsence(e)
    )
    if (dangling) {
      return { safe: false, exists: true, realPath: null }
    }
    if (protectedRoots.length === 0) {
      return { safe: true, exists: false, realPath: null }
    }
    const parents = await Promise.all(
      ancestorPaths(dirname(path)).map((dir) =>
        realpathUnlessAbsent(dir).catch(() => false as const)
      )
    )
    const nearest = parents.find((p) => p !== null)
    if (!nearest || wslDistroRoot(nearest)) {
      return { safe: false, exists: false, realPath: null }
    }
    const ok = await isOutsideProtectedRoots(join(nearest, '_'), protectedRoots).catch(() => false)
    return { safe: ok, exists: false, realPath: null }
  }
  const ok =
    (await isOutsideProtectedRoots(path, protectedRoots).catch(() => false)) &&
    (await isOutsideProtectedRoots(resolved.realPath, protectedRoots).catch(() => false))
  return { safe: ok, exists: true, realPath: resolved.realPath }
}

export type ReconcileEntryState = {
  name: RolloutName
  path: string
  isHardLink: boolean
  content: string | null
  entryVersion: string
  version: string
}

/** Verifies group directories, entries, and symlink targets stay outside WSL and protected roots. */
export async function verifyReconcileGroupPaths(args: {
  dbDir: string
  homes: readonly string[]
  found: readonly ReconcileEntryState[]
  readEntry: (name: RolloutName) => Promise<ReconcileEntryState | null>
  versions: ReadonlyMap<string, string>
  protectedRoots: readonly ProtectedRoot[]
  reconciled: ReadonlySet<string>
}): Promise<'ok' | 'changedMidCheck' | 'protected'> {
  const { protectedRoots: roots } = args
  const checkDir = async (dir: string, opt: boolean) => {
    const res = await safeRealpathOutsideWsl(dir)
    if (res.kind === 'blocked') {
      return false
    }
    return res.kind === 'absent' ? opt : isOutsideProtectedRoots(join(res.realPath, '_'), roots)
  }
  const dirChecks = [
    checkDir(args.dbDir, false),
    ...args.homes.flatMap((h) => [
      checkDir(h, false),
      checkDir(join(h, 'sessions'), true),
      checkDir(join(h, 'archived_sessions'), true)
    ])
  ]
  if ((await Promise.all(dirChecks)).includes(false)) {
    return 'protected'
  }
  const homeSet = new Set(args.homes)
  const states = await Promise.all(
    args.found
      .filter((s) => !s.name.isLegacyCopy && homeSet.has(s.name.home))
      .map(async (orig) => {
        const s = await args.readEntry(orig.name)
        if (!s) {
          return 'ok'
        }
        const rec = !orig.isHardLink && orig.content !== null && args.reconciled.has(orig.content)
        if (
          rec
            ? s.content !== null || s.entryVersion !== orig.entryVersion
            : s.version !== args.versions.get(orig.path)
        ) {
          return 'changedMidCheck'
        }
        if (s.isHardLink || s.content !== null) {
          const check = await isPathSafeOutsideProtectedRoots(s.path, roots)
          return check.safe ? 'ok' : 'protected'
        }
        const rawLink = await readlink(s.path).catch(() => null)
        return !wslDistroRoot(s.path) &&
          !(rawLink && wslDistroRoot(rawLink)) &&
          (await isOutsideProtectedRoots(s.path, roots))
          ? 'ok'
          : 'protected'
      })
  )
  return states.includes('protected')
    ? 'protected'
    : states.includes('changedMidCheck')
      ? 'changedMidCheck'
      : 'ok'
}

/** Without inodes to compare, only a home whose real path is exactly the root's is that root. */
async function isHomeRealPath(homes: readonly string[], realPath: string): Promise<boolean> {
  const homePaths = await Promise.all(
    homes.map((home) => realpathUnlessAbsent(home).catch(() => null))
  )
  return homePaths.includes(realPath)
}

/**
 * Each protected root for the rollout at `stem` (`YYYY/MM/DD/<name>`), unless it is the very folder
 * of a home Orca deletes from. A root that can't be read for a reason other than being gone throws.
 */
export async function resolveProtectedRoots(
  { homes, protectedRoots }: RolloutHomes,
  stem: string
): Promise<ProtectedRoot[]> {
  if (protectedRoots.length === 0) {
    return []
  }
  // A home that can't be read matches no root, so the root stays protected.
  const homeIds = new Set(await Promise.all(homes.map((home) => folderId(home).catch(() => null))))
  const dated = dirname(stem).split('/')
  const resolved: ProtectedRoot[] = []
  for (const root of protectedRoots) {
    // Reading it would boot a stopped distro, and links inside the distro can reach it by any path
    // there: every name that resolves into that distro stays.
    const wslRoot = wslDistroRoot(root)
    if (wslRoot) {
      resolved.push({ folderIds: new Set(), inodelessRealPath: wslRoot })
      continue
    }
    const realPath = await realpathUnlessAbsent(root)
    if (!realPath) {
      continue
    }
    const rootId = await folderId(realPath)
    if (rootId ? homeIds.has(rootId) : await isHomeRealPath(homes, realPath)) {
      continue
    }
    // Where this rollout's names or marker sit in the root: a home's subfolder mounted from one of
    // these has no ancestor that is the root itself.
    const ids = await Promise.all(
      [
        join(realPath, 'sessions', ...dated),
        join(realPath, 'archived_sessions'),
        join(realPath, '.orca-session-copies', ...dated)
      ].map(folderId)
    )
    resolved.push({
      folderIds: new Set([rootId, ...ids].filter((id) => id !== null)),
      inodelessRealPath: rootId === null ? realPath : null
    })
  }
  return resolved
}

/**
 * False when the name's folder, or any folder above it, is a protected root or one of its folders;
 * checked right before removal. Identity, not spelling: a link, mount or other spelling of the root
 * is still the root.
 */
export async function isOutsideProtectedRoots(
  path: string,
  protectedRoots: readonly ProtectedRoot[]
): Promise<boolean> {
  if (protectedRoots.length === 0) {
    return true
  }
  const realFolder = await realpathUnlessAbsent(dirname(path))
  if (realFolder === null) {
    return false
  }
  if (
    protectedRoots.some(
      (root) =>
        root.inodelessRealPath !== null && isPathInsideOrEqual(root.inodelessRealPath, realFolder)
    )
  ) {
    return false
  }
  // A root in WSL has no ids to find.
  if (protectedRoots.every((root) => root.folderIds.size === 0)) {
    return true
  }
  for (let folder = realFolder; ; folder = dirname(folder)) {
    const id = await folderId(folder)
    if (id !== null && protectedRoots.some((root) => root.folderIds.has(id))) {
      return false
    }
    if (dirname(folder) === folder) {
      return true
    }
  }
}
