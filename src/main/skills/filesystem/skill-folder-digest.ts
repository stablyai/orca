import { createHash } from 'node:crypto'
import { posix as pathPosix } from 'node:path'
import { observeSkillPackage } from '../package-archive/skill-package-identity'

const SHA256SUM_LINE = /^([0-9a-f]{64}) [ *](.+)$/

const HASH_TIMEOUT_SECONDS = 3
const HASH_MAX_FILE_BYTES = 4 * 1024 * 1024

/** POSIX sh. Emits one H record: every file under the folders in "$@", then their hashes. */
export const WSL_FOLDER_HASHES_SCRIPT = [
  'if folder_files=$(find -H "$@" ! -type d -print 2>/dev/null); then',
  // A listed file without a hash (link, unreadable, too large, out of time) leaves its folder without a digest.
  `  folder_hashes=$(timeout ${HASH_TIMEOUT_SECONDS} find -H "$@" -type f -size -${HASH_MAX_FILE_BYTES}c -exec sha256sum {} + 2>/dev/null)`,
  `  printf '%s\\0%s\\0%s\\0' H "$folder_files" "$folder_hashes"`,
  'fi'
].join('\n')

/** Covers every file's path and content; throws when the folder is unreadable, linked or too large. */
export async function skillFolderDigest(directoryPath: string): Promise<string> {
  const { files } = await observeSkillPackage(directoryPath)
  return digestOf(files.map((file) => [file.path, file.exactSha256]))
}

function digestOf(files: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(files)).digest('hex')
}

/** One digest per folder whose every listed file has a hash; other folders get none. */
export function wslFolderDigests(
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
  // Nested folders list their shared files twice.
  for (const path of [...new Set(listing.split('\n'))].sort()) {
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
      digests.set(directory, digestOf(files))
    }
  }
  return digests
}
