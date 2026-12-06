import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveQwenScanRoots } from '../../shared/agent-usage/analytics/qwen-usage-path'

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
  const paths: QwenTokenUsageFileRef[] = []
  for (const runtimeRoot of qwenHomes) {
    const usageDir = join(runtimeRoot, 'usage')
    try {
      const entries = await readdir(usageDir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isFile() && TOKEN_USAGE_FILE.test(entry.name)) {
          paths.push({ path: join(usageDir, entry.name) })
        }
      }
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error
      }
    }
  }
  return paths.sort((left, right) => left.path.localeCompare(right.path))
}
