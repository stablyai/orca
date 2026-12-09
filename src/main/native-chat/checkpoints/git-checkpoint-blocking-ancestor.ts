import { lstat, stat } from 'node:fs/promises'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

/** The nearest ancestor of `relPath` that exists as something other than a directory, if any. */
export async function findBlockingAncestor(
  topLevel: string,
  relPath: string,
  wslDistro: string | undefined
): Promise<string | null> {
  const segments = relPath.split('/')
  // Windows reports a path under a file as ENOENT, like any other missing path, so the walk below
  // runs for every missing file there: a parent that is already a directory rules a blocker out.
  if (process.platform === 'win32' && segments.length > 1) {
    const parent = resolveContainedHostTarget(topLevel, segments.slice(0, -1).join('/'), wslDistro)
    if (
      parent &&
      (await stat(parent.hostPath).then(
        (info) => info.isDirectory(),
        () => false
      ))
    ) {
      return null
    }
  }
  let prefix = ''
  for (let i = 0; i + 1 < segments.length; i++) {
    prefix = prefix ? `${prefix}/${segments[i]}` : segments[i]!
    const anc = resolveContainedHostTarget(topLevel, prefix, wslDistro)
    if (!anc) {
      continue
    }
    const ancIsDir = await lstat(anc.hostPath)
      .then((s) => s.isDirectory())
      .catch(() => true)
    if (!ancIsDir) {
      return prefix
    }
  }
  return null
}
