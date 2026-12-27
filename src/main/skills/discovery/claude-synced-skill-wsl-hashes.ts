import { createHash } from 'node:crypto'
import { posix as pathPosix } from 'node:path'

const SHA256SUM_LINE = /^([0-9a-f]{64}) [ *](.+)$/

/** One digest per folder whose every listed file has a hash; other folders get none. */
export function wslSyncedFolderDigests(
  directoryPaths: readonly string[],
  listing: string,
  hashes: string
): Map<string, string> {
  const hashByPath = new Map<string, string>()
  for (const line of hashes.split('\n')) {
    const match = SHA256SUM_LINE.exec(line)
    if (match) {
      hashByPath.set(match[2], match[1])
    }
  }
  const filesByDirectory = new Map<string, string[] | null>(
    directoryPaths.map((path) => [path, []])
  )
  for (const path of listing.split('\n').sort()) {
    const hash = hashByPath.get(path)
    let directory = pathPosix.dirname(path)
    while (directory !== pathPosix.dirname(directory)) {
      const files = filesByDirectory.get(directory)
      if (files && hash) {
        files.push(`${hash} ${path.slice(directory.length)}`)
      } else if (files) {
        filesByDirectory.set(directory, null)
      }
      directory = pathPosix.dirname(directory)
    }
  }
  const digests = new Map<string, string>()
  for (const [directory, files] of filesByDirectory) {
    if (files?.length) {
      digests.set(directory, createHash('sha256').update(JSON.stringify(files)).digest('hex'))
    }
  }
  return digests
}
