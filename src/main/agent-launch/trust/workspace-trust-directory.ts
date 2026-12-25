import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'

// A queued grant belongs to this directory, even when the path is reused before launch.
export function trustDirectoryId(entry: BigIntStats): string | null {
  return entry.isDirectory() && (entry.ino !== 0n || entry.birthtimeNs > 0n)
    ? `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`
    : null
}

export async function readTrustDirectoryId(path: string): Promise<string | null> {
  return trustDirectoryId(await stat(path, { bigint: true }))
}
