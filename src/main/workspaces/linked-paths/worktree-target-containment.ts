import { lstat, mkdir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { hasErrorCode, isFileMissing } from '#shared/errors/errno-code'
import { isDescendantOrEqualAsync } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  realpathAcrossWslDriveMount,
  windowsFsPath
} from '../../wsl/filesystem/wsl-unc-drive-fs-path'

async function isCanonicalDirectoryContained(
  candidatePath: string,
  canonicalRoot: string
): Promise<string | null> {
  try {
    const canonical = resolve(await realpathAcrossWslDriveMount(candidatePath))
    if (!(await isDescendantOrEqualAsync(canonical, canonicalRoot))) {
      return null
    }
    return (await stat(windowsFsPath(canonical))).isDirectory() ? canonical : null
  } catch {
    return null
  }
}

export type ResolveContainedTargetParentOptions = {
  createMissing?: boolean
  requireExisting?: boolean
}

/**
 * Verifies every existing parent segment of `relativePath` resolves inside `canonicalRoot`,
 * allowing internal symlinks while blocking symlinks/junctions that escape the worktree or dangle.
 * With `createMissing`, null still means blocked; a folder that can't be read or created throws.
 */
export async function resolveContainedTargetParent(
  rootPath: string,
  canonicalRoot: string,
  relativePath: string,
  options: ResolveContainedTargetParentOptions = {}
): Promise<string | null> {
  const segments = relativePath.split(sep === '\\' ? /[/\\]+/ : /\/+/).filter(Boolean)
  const parentSegments = segments.slice(0, -1)
  if (parentSegments.length === 0) {
    return canonicalRoot
  }

  let current = resolve(rootPath)
  let deepestExisting = current
  let missingStartIndex = parentSegments.length

  for (let index = 0; index < parentSegments.length; index += 1) {
    current = join(current, parentSegments[index]!)
    let entryStat: Awaited<ReturnType<typeof lstat>>
    try {
      entryStat = await lstat(windowsFsPath(current))
    } catch (error) {
      if (isFileMissing(error)) {
        missingStartIndex = index
        break
      }
      if (options.createMissing) {
        throw error
      }
      return null
    }

    if (entryStat.isSymbolicLink()) {
      if ((await isCanonicalDirectoryContained(current, canonicalRoot)) === null) {
        return null
      }
    } else if (!entryStat.isDirectory()) {
      return null
    }
    deepestExisting = current
  }

  const canonicalDeepest = await isCanonicalDirectoryContained(deepestExisting, canonicalRoot)
  if (canonicalDeepest === null) {
    return null
  }
  if (options.requireExisting && missingStartIndex < parentSegments.length) {
    return null
  }
  if (!options.createMissing || missingStartIndex >= parentSegments.length) {
    return canonicalDeepest
  }

  let parent = canonicalDeepest
  for (let index = missingStartIndex; index < parentSegments.length; index += 1) {
    const next = join(parent, parentSegments[index]!)
    try {
      await mkdir(windowsFsPath(next))
    } catch (error) {
      if (!hasErrorCode(error, 'EEXIST')) {
        throw error
      }
    }
    const verified = await isCanonicalDirectoryContained(next, canonicalRoot)
    if (verified === null) {
      return null
    }
    parent = verified
  }
  return parent
}
