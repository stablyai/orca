import { normalizePosixUnderRoot } from './import-candidate-paths'

const CONFIG_DIR_TEMPLATE = '${configDir}'

/** Expands a leading TypeScript 5.5 `${configDir}` template like tsc (template -> `./`); null when absent. */
function expandConfigDirPrefix(path: string, configDirRel: string): string | null {
  return path.startsWith(CONFIG_DIR_TEMPLATE)
    ? joinBaseAndTarget(configDirRel, `./${path.slice(CONFIG_DIR_TEMPLATE.length)}`)
    : null
}

export function joinBaseAndTarget(baseUrl: string, target: string): string {
  return baseUrl ? `${baseUrl}/${target}` : target
}

/** Resolves `compilerOptions.baseUrl` to a worktree-relative dir; null when it escapes the worktree. */
export function resolveTsconfigBaseUrl(
  rawBaseUrl: string,
  configDirRel: string,
  templateConfigDirRel: string
): string | null {
  return normalizePosixUnderRoot(
    expandConfigDirPrefix(rawBaseUrl, templateConfigDirRel) ??
      joinBaseAndTarget(configDirRel, rawBaseUrl),
    { allowRoot: true }
  )
}

/** Resolves a `paths` target like tsc: `${configDir}` expands before the `*` capture is filled in, never inside it. */
export function expandTsconfigRuleTarget(
  ruleBase: string,
  ruleConfigDir: string,
  target: string,
  capture?: string
): string | null {
  // Functional replacer prevents `$&` / `$$` expansion in Remix/SvelteKit `$id` routes.
  const fill = (path: string): string =>
    capture === undefined ? path : path.replace('*', () => capture)
  const expanded = expandConfigDirPrefix(target, ruleConfigDir)
  if (expanded === null) {
    return joinBaseAndTarget(ruleBase, fill(target))
  }
  // TypeScript normalizes the template before substituting a capture that may itself end in a slash.
  const template = normalizePosixUnderRoot(expanded, { allowRoot: true })
  return template === null ? null : fill(template || '.')
}

export function dirnameRel(relPath: string): string {
  return relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : ''
}

export function resolveRelativeConfigPath(
  baseDir: string,
  rawPath: string,
  suffix: string
): string | null {
  const clean = rawPath.trim().replace(/\\/g, '/')
  if (!clean || clean.includes('\0') || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) {
    return null
  }
  const withExt = clean.endsWith('.json') ? clean : `${clean.replace(/\/+$/, '')}${suffix}`
  return normalizePosixUnderRoot(joinBaseAndTarget(baseDir, withExt))
}

export function ancestorDirsBelowRoot(
  importerRelativePath: string,
  maxDepth = 16
): { dirs: string[]; truncated: boolean } {
  const normalized = normalizePosixUnderRoot(importerRelativePath)
  if (!normalized) {
    return { dirs: [], truncated: false }
  }
  const dirs: string[] = []
  let dir = dirnameRel(normalized)
  while (dir && dirs.length < maxDepth) {
    dirs.push(dir)
    dir = dirnameRel(dir)
  }
  return { dirs, truncated: Boolean(dir) }
}

export type LoadBudget = {
  readsRemaining: number
  hadReadError: boolean
  signal?: AbortSignal
  activeReads: number
  readQueue: (() => void)[]
  readQueueHead: number
}

export function createLoadBudget(maxReads: number, signal?: AbortSignal): LoadBudget {
  return {
    readsRemaining: maxReads,
    hadReadError: false,
    signal,
    activeReads: 0,
    readQueue: [],
    readQueueHead: 0
  }
}

export async function runWithReadSlot<T>(
  budget: LoadBudget,
  maxConcurrency: number,
  read: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (budget.signal?.aborted || budget.readsRemaining <= 0) {
    budget.hadReadError = true
    return { ok: false }
  }
  if (budget.activeReads >= maxConcurrency) {
    await new Promise<void>((resolve) => {
      budget.readQueue.push(() => {
        budget.activeReads += 1
        resolve()
      })
    })
  } else {
    budget.activeReads += 1
  }
  try {
    if (budget.signal?.aborted || budget.readsRemaining <= 0) {
      budget.hadReadError = true
      return { ok: false }
    }
    budget.readsRemaining -= 1
    return { ok: true, value: await read() }
  } catch {
    budget.hadReadError = true
    return { ok: false }
  } finally {
    budget.activeReads -= 1
    const next = budget.readQueue[budget.readQueueHead]
    if (next) {
      budget.readQueueHead += 1
      if (budget.readQueueHead >= budget.readQueue.length) {
        budget.readQueue.length = 0
        budget.readQueueHead = 0
      }
      next()
    }
  }
}

export async function mapBudgetedBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  budget: LoadBudget,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  for (let offset = 0; offset < items.length; offset += batchSize) {
    if (budget.signal?.aborted || budget.readsRemaining <= 0) {
      budget.hadReadError = true
      break
    }
    const batch = items.slice(offset, offset + batchSize)
    results.push(...(await Promise.all(batch.map(worker))))
  }
  return results
}

export function setBoundedGeneration(
  map: Map<string, number>,
  key: string,
  generation: number,
  maxEntries: number
): void {
  map.delete(key)
  if (map.size >= maxEntries) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
  map.set(key, generation)
}

export function mergeUniqueByPath<
  T extends { configPath: string; scope?: { incompleteInheritance?: boolean } }
>(first: readonly T[] | undefined, second: readonly T[] | undefined, ignoreCase = false): T[] {
  const indexByPath = new Map<string, number>()
  const merged: T[] = []
  for (const item of [...(first ?? []), ...(second ?? [])]) {
    const key = ignoreCase ? item.configPath.toLowerCase() : item.configPath
    const existingIdx = indexByPath.get(key)
    if (existingIdx === undefined) {
      indexByPath.set(key, merged.length)
      merged.push(item)
    } else if (
      merged[existingIdx].scope?.incompleteInheritance &&
      !item.scope?.incompleteInheritance
    ) {
      merged[existingIdx] = item
    }
  }
  return merged
}
