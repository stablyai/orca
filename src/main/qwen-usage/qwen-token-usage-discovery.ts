import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveQwenScanRoots } from '../../shared/agent-usage/analytics/qwen-usage-path'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'

const TOKEN_USAGE_FILE = /^token-usage-\d{4}-\d{2}\.jsonl$/i

export type QwenTokenUsageFileRef = {
  path: string
}

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** Sorted paths keep duplicate event ownership deterministic across monthly shards. */
export async function listQwenTokenUsageFiles(
  qwenHomes: readonly string[] = resolveQwenScanRoots()
): Promise<QwenTokenUsageFileRef[]> {
  // Dedupe by comparison key so alias roots (trailing slash, same inode path) do not double-merge.
  const pathsByKey = new Map<string, QwenTokenUsageFileRef>()
  for (const runtimeRoot of qwenHomes) {
    const usageDir = join(runtimeRoot, 'usage')
    try {
      const entries = await readdir(usageDir, { withFileTypes: true })
      for (const entry of entries) {
        // Dirent uses lstat; follow symlinked shards and let statTokenUsageFile reject non-files.
        if ((entry.isFile() || entry.isSymbolicLink()) && TOKEN_USAGE_FILE.test(entry.name)) {
          const path = join(usageDir, entry.name)
          const key = normalizeRuntimePathForComparison(path)
          if (!pathsByKey.has(key)) {
            pathsByKey.set(key, { path })
          }
        }
      }
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error
      }
    }
  }
  return [...pathsByKey.values()].sort((left, right) => left.path.localeCompare(right.path))
}
