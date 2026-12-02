import { join, relative } from 'node:path'
import { lstatWithoutArchiveLock } from '../asar-transparent-fs'

export async function resolveListedUnicodeRelativePath(
  rootPath: string,
  requestedPath: string,
  resolvedPath: string,
  resolveRoot: (root: string) => Promise<string>
): Promise<string | undefined> {
  const requested = relative(rootPath, requestedPath)
  if (
    requestedPath === resolvedPath ||
    !requested ||
    requested === '..' ||
    requested.startsWith('../')
  ) {
    return
  }
  const listed = relative(await resolveRoot(rootPath), resolvedPath)
  if (listed === requested || listed.normalize('NFC') !== requested.normalize('NFC')) {
    return
  }
  // A distinct symlink can resolve to a canonically equivalent name without being its alias.
  const requestedParts = requested.split('/')
  const listedParts = listed.split('/')
  const differingEntries = requestedParts.flatMap((name, index) =>
    name === listedParts[index] ? [] : [join(rootPath, ...requestedParts.slice(0, index + 1))]
  )
  const entries = await Promise.all(differingEntries.map(lstatWithoutArchiveLock))
  return entries.some((entry) => entry.isSymbolicLink()) ? undefined : listed
}
