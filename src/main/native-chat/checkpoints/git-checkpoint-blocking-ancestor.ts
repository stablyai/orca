import { lstat, stat } from 'node:fs/promises'
import { fsErrorCode } from './git-checkpoint-attributes-guard'
import {
  buildCheckpointEnv,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

type AncestorKind = 'dir' | 'dirLink' | 'nonDir' | 'missing'

/** `dirLink` is the directory link Git for Windows walks through to reach `path`, if any. */
export type BlockingAncestor = { path: string; dirLink: string | null }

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
 * Returns a finder for the shallowest ancestor of a relPath that Git would delete to create the
 * checkpoint directory, or null when nothing blocks. A missing file under a directory link is not
 * blocked. For a file below a directory link, POSIX Git replaces the link itself, while Git for
 * Windows walks through a junction and deletes the file, so `windowsGit` reports the file and the
 * link it sits behind. Ancestor kinds are cached for the finder's lifetime (one preflight).
 */
export function createBlockingAncestorFinder(
  topLevel: string,
  wslDistro: string | undefined,
  windowsGit: boolean
): (relPath: string) => Promise<BlockingAncestor | null> {
  const kindCache = new Map<string, AncestorKind>()
  return async (relPath) => {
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
        return windowsGit
          ? { path: prefix, dirLink: firstDirLink }
          : { path: firstDirLink ?? prefix, dirLink: null }
      }
    }
    return null
  }
}

/**
 * Refuses when Git ignores a blocking ancestor and returns the ones restore would delete. Node
 * cannot tell a junction from a directory symlink, so Git decides: it rejects a path beyond a
 * symlink, and for that path it only unlinks the symlink, leaving the file behind it intact.
 * Paths with one parent share that verdict, so each parent is checked on its own and one rejected
 * path cannot hide another. Any other check-ignore failure still fails closed.
 */
export async function refuseIgnoredBlockingAncestors(
  target: CheckpointGitTarget,
  ancestors: readonly BlockingAncestor[]
): Promise<string[]> {
  const unlinked: string[] = []
  const linkedByParent = new Map<string, string[]>()
  for (const { path, dirLink } of ancestors) {
    if (!dirLink) {
      unlinked.push(path)
      continue
    }
    const parent = path.slice(0, path.lastIndexOf('/'))
    const group = linkedByParent.get(parent)
    if (group) {
      group.push(path)
    } else {
      linkedByParent.set(parent, [path])
    }
  }
  const deletable: string[] = []
  const batches = [
    ...(unlinked.length > 0 ? [{ paths: unlinked, linked: false }] : []),
    ...[...linkedByParent.values()].map((paths) => ({ paths, linked: true }))
  ]
  for (const { paths, linked } of batches) {
    const stdin = `${paths.join('\0')}\0`
    const result = await runCheckpointGit(target, ['check-ignore', '--no-index', '-z', '--stdin'], {
      stdin,
      allowNonZeroExit: true,
      maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536),
      ...(linked ? { env: { ...buildCheckpointEnv(), LC_ALL: 'C' } } : {})
    })
    if (result.exitCode > 1) {
      if (linked && result.stderr.includes('is beyond a symbolic link')) {
        continue
      }
      throw new Error(
        result.stderr.trim() || 'Could not inspect blocking ancestor files before restore.'
      )
    }
    const firstIgnored = result.stdout.split('\0').find((entry) => entry.length > 0)
    if (firstIgnored) {
      throw new Error(
        `Cannot restore checkpoint: ignored file "${firstIgnored}" blocks a checkpoint directory and would be permanently deleted.`
      )
    }
    deletable.push(...paths)
  }
  return deletable
}
