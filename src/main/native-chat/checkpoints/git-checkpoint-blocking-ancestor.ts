import { lstat, stat } from 'node:fs/promises'
import { fsErrorCode } from './git-checkpoint-attributes-guard'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

export type AncestorKind = 'dir' | 'dirLink' | 'nonDir' | 'missing'

// Other errors count as directories so an unreadable ancestor never blocks.
async function ancestorKind(hostPath: string): Promise<AncestorKind> {
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(hostPath)
  } catch (error) {
    return fsErrorCode(error) === 'ENOENT' ? 'missing' : 'dir'
  }
  if (info.isDirectory()) {
    return 'dir'
  }
  if (!info.isSymbolicLink()) {
    return 'nonDir'
  }
  const followsToDir = await stat(hostPath).then(
    (s) => s.isDirectory(),
    () => true
  )
  return followsToDir ? 'dirLink' : 'nonDir'
}

/**
 * The shallowest ancestor of `relPath` that Git would delete to create the checkpoint directory,
 * or null when nothing blocks. A missing file under a directory link is not blocked. For a file
 * below a directory link, POSIX Git replaces the link itself, while Git for Windows walks through
 * a junction and deletes the file, so `windowsGit` reports the file. (Node cannot tell a junction
 * from a directory symlink; for the latter check-ignore refuses the path as beyond a symlink.)
 * `kindCache` is keyed by ancestor relPath and shared across one preflight.
 */
export async function findBlockingAncestor(
  topLevel: string,
  relPath: string,
  wslDistro: string | undefined,
  windowsGit: boolean,
  kindCache: Map<string, AncestorKind>
): Promise<string | null> {
  const segments = relPath.split('/')
  let prefix = ''
  let firstDirLink: string | null = null
  for (let i = 0; i + 1 < segments.length; i++) {
    prefix = prefix ? `${prefix}/${segments[i]}` : segments[i]!
    let kind = kindCache.get(prefix)
    if (kind === undefined) {
      const anc = resolveContainedHostTarget(topLevel, prefix, wslDistro)
      kind = anc ? await ancestorKind(anc.hostPath) : 'dir'
      kindCache.set(prefix, kind)
    }
    if (kind === 'missing') {
      return null
    }
    if (kind === 'dirLink') {
      firstDirLink ??= prefix
    } else if (kind === 'nonDir') {
      return windowsGit ? prefix : (firstDirLink ?? prefix)
    }
  }
  return null
}

function dirLinkAbove(
  relPath: string,
  kindCache: ReadonlyMap<string, AncestorKind>
): string | null {
  const segments = relPath.split('/')
  let prefix = ''
  for (let i = 0; i + 1 < segments.length; i++) {
    prefix = prefix ? `${prefix}/${segments[i]}` : segments[i]!
    if (kindCache.get(prefix) === 'dirLink') {
      return prefix
    }
  }
  return null
}

/**
 * Git rejects a path below a directory symlink as "beyond a symbolic link" (a junction passes), so
 * a blocking file reported behind a link cannot be checked and the restore must be refused.
 */
export function linkedBlockingAncestorRefusal(
  blockingPaths: readonly string[],
  kindCache: ReadonlyMap<string, AncestorKind>
): string | null {
  for (const relPath of blockingPaths) {
    const link = dirLinkAbove(relPath, kindCache)
    if (link) {
      return `Cannot restore checkpoint: "${relPath}" sits under a directory symlink "${link}" and Git cannot check whether restoring would permanently delete it.`
    }
  }
  return null
}
