import { isAbsolute, join, relative, resolve } from 'node:path'
import { lstatWithoutArchiveLock, realpathWithoutArchiveLock } from '../asar-transparent-fs'

export async function resolveListedUnicodeRelativePath(
  rootPath: string,
  requestedPath: string,
  resolvedPath: string
): Promise<string | undefined> {
  const root = resolve(rootPath)
  const requested = relative(root, requestedPath)
  if (
    !isAbsolute(rootPath) ||
    !isAbsolute(requestedPath) ||
    requestedPath === resolvedPath ||
    !requested ||
    requested === '..' ||
    requested.startsWith('../')
  ) {
    return
  }
  // The caller has already authorized and resolved the file. Its ancestor only anchors the spelling.
  const listed = relative(await realpathWithoutArchiveLock(root), resolvedPath)
  if (listed === requested || listed.normalize('NFC') !== requested.normalize('NFC')) {
    return
  }
  // A distinct symlink can resolve to a canonically equivalent name without being its alias.
  const requestedParts = requested.split('/')
  const listedParts = listed.split('/')
  const differingEntries = requestedParts.flatMap((name, index) =>
    name === listedParts[index] ? [] : [join(root, ...requestedParts.slice(0, index + 1))]
  )
  const entries = await Promise.all(differingEntries.map(lstatWithoutArchiveLock))
  return entries.some((entry) => entry.isSymbolicLink()) ? undefined : listed
}
