import { join, resolve } from 'node:path'

/** Why: APFS and NTFS resolve `dark.json` to a committed `DARK.json`, but Linux does not. */
export async function assertExactPathSpelling(
  rootDir: string,
  relativePath: string,
  listDirectory: (dir: string) => Promise<string[]>
): Promise<void> {
  let dir = resolve(rootDir)
  for (const segment of relativePath.split(/[\\/]/)) {
    const names = await listDirectory(dir)
    if (!names.includes(segment)) {
      const lower = segment.toLowerCase()
      const actual = names.find((name) => name.toLowerCase() === lower)
      throw new Error(
        actual === undefined
          ? `"${segment}" does not match its on-disk name (check case and Unicode normalization)`
          : `"${segment}" is spelled "${actual}" on disk; paths are case-sensitive on Linux`
      )
    }
    dir = join(dir, segment)
  }
}
