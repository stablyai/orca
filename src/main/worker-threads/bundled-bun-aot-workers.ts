import { basename, dirname, join } from 'node:path'
import { isBunAotExecutable, isBunVirtualPath } from '../../shared/runtime/bun-compiled-executable'

declare const __ORCA_BUNDLED_AOT_WORKERS__: boolean | undefined

/** Repo-relative `.js` paths bundled into desktop `orca-runtime` beside `Bun.main`. */
export const BUNDLED_BUN_AOT_WORKER_ENTRIES: Readonly<Record<string, string>> = {
  'usage-scan-worker-entry.js': 'src/main/usage/scan-worker/usage-scan-worker-entry.js',
  'session-search-worker-entry.js':
    'src/main/ai-vault-search/worker/session-search-worker-entry.js',
  'foreign-sqlite-reader-entry.js':
    'src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.js',
  'journal-sql-reader-entry.js':
    'src/main/native-chat/agent-session-journal/journal-sql-reader-entry.js',
  'worktree-catalog-worker-entry.js':
    'src/main/workspaces/catalog/worker/worktree-catalog-worker-entry.js',
  'workspace-space-scan-worker-entry.js':
    'src/main/workspaces/space-analysis/workspace-space-scan-worker-entry.js',
  'claude-conversation-fork-worker-entry.js':
    'src/main/claude/transcripts/claude-conversation-fork-worker-entry.js'
}

function readBunMain(): string | undefined {
  const bun: unknown = Object.getOwnPropertyDescriptor(globalThis, 'Bun')?.value
  if (typeof bun === 'object' && bun !== null && 'main' in bun && typeof bun.main === 'string') {
    return bun.main
  }
  return undefined
}

export function resolveBundledBunAotWorkerPath(
  entryFileName: string,
  options: {
    hasBundledWorkers?: boolean
    bunMain?: string | undefined
  } = {}
): string | null {
  const hasBundledWorkers =
    options.hasBundledWorkers ??
    (isBunAotExecutable() &&
      typeof __ORCA_BUNDLED_AOT_WORKERS__ === 'boolean' &&
      __ORCA_BUNDLED_AOT_WORKERS__)
  if (!hasBundledWorkers) {
    return null
  }
  const key = basename(entryFileName)
  const relativePath = Object.hasOwn(BUNDLED_BUN_AOT_WORKER_ENTRIES, key)
    ? BUNDLED_BUN_AOT_WORKER_ENTRIES[key]
    : undefined
  if (!relativePath) {
    return null
  }
  const bunMain = options.bunMain ?? readBunMain()
  if (!bunMain || !isBunVirtualPath(bunMain)) {
    return null
  }
  return join(dirname(bunMain), relativePath)
}
