import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison as norm
} from '../../../../shared/file-access/cross-platform-path'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { listAiVaultSessions } from '../../../ai-vault/listing/cached-session-list'
import { readRolloutHeader } from './codex-rollout-history-base-header'
import { CODEX_ARCHIVED_DATED_ROLLOUT_NAME, resolveRolloutStem } from './codex-rollout-names'
import {
  safeRealpathOutsideWsl,
  wslDistroRoot,
  type RolloutHomes
} from './codex-rollout-protected-roots'

/** Strict per-sweep cap on archived rollout file inspections so huge archives stay bounded. */
export const MAX_ARCHIVED_CODEX_ROLLOUT_INSPECTIONS = 250
const YIELD_BATCH = 32
const MAX_CWD_CACHE = 2048
const MAX_CURSOR_CACHE = 128

type CachedHeaderCwd = { mtimeMs: number; size: number; cwd: string | null }
export type ArchivedCodexSweepCandidate = {
  agent: 'codex'
  filePath: string
  cwd: string
  modifiedAt: string
  executionHostId: typeof LOCAL_EXECUTION_HOST_ID
}

const cwdCache = new Map<string, CachedHeaderCwd>()
const dirCursor = new Map<string, number>()
let homeCursor = 0

const realOutsideWsl = async (p: string): Promise<string | null> => {
  const res = await safeRealpathOutsideWsl(p)
  return res.kind === 'ok' ? res.realPath : null
}
const yieldMacrotask = () => new Promise<void>((resolve) => setImmediate(resolve))

function rememberCwd(key: string, entry: CachedHeaderCwd): void {
  if (cwdCache.size >= MAX_CWD_CACHE && !cwdCache.has(key)) {
    const oldest = cwdCache.keys().next().value
    if (oldest !== undefined) {
      cwdCache.delete(oldest)
    }
  }
  cwdCache.set(key, entry)
}

function advanceCursor(dirKey: string, next: number): void {
  if (dirCursor.size >= MAX_CURSOR_CACHE && !dirCursor.has(dirKey)) {
    const oldest = dirCursor.keys().next().value
    if (oldest !== undefined) {
      dirCursor.delete(oldest)
    }
  }
  dirCursor.set(dirKey, next)
}

export function resetArchivedCodexDiscoveryCacheForTest(): void {
  cwdCache.clear()
  dirCursor.clear()
  homeCursor = 0
}

/** Bounded discovery of archived Codex rollouts in `archived_sessions/` matching `scopePaths`. */
export async function listBoundedArchivedCodexSessions(args: {
  homes: readonly string[]
  protectedRoots: readonly string[]
  scopePaths?: readonly string[]
  existingFilePaths: readonly string[]
  now: number
  maxInspections?: number
  signal?: AbortSignal
}): Promise<ArchivedCodexSweepCandidate[]> {
  args.signal?.throwIfAborted()
  const maxInspections = args.maxInspections ?? MAX_ARCHIVED_CODEX_ROLLOUT_INSPECTIONS
  if (args.homes.length === 0 || maxInspections <= 0) {
    return []
  }

  const homeRealPaths = await Promise.all(args.homes.map(realOutsideWsl))
  const homeRealKeys = new Set(
    homeRealPaths.filter((p): p is string => p !== null).map((p) => norm(p))
  )
  const protectedPaths = (
    await Promise.all(
      args.protectedRoots.map(async (root) => {
        const wsl = wslDistroRoot(root)
        if (wsl) {
          return wsl
        }
        const real = await realOutsideWsl(root)
        return real && !homeRealKeys.has(norm(real)) ? real : null
      })
    )
  ).filter((p): p is string => p !== null)
  const isProtected = (p: string) =>
    Boolean(wslDistroRoot(p)) || protectedPaths.some((root) => isPathInsideOrEqual(root, p))

  const seenPaths = new Set(args.existingFilePaths.map((p) => norm(p)))
  const seenStems = new Set<string>()
  for (const existing of args.existingFilePaths) {
    const stem = resolveRolloutStem(args.homes, existing)
    if (stem) {
      seenStems.add(stem)
    }
  }
  const scopes = args.scopePaths?.filter((p) => p.length > 0) ?? []
  const matchesScope = (cwd: string) =>
    scopes.length === 0 || scopes.some((scope) => isPathInsideOrEqual(scope, cwd))

  const inspectedDirs = new Set<string>()
  const results: ArchivedCodexSweepCandidate[] = []
  let budget = maxInspections

  const inspectFile = async (
    archivedDir: string,
    fileName: string
  ): Promise<{
    stem: string
    pathKey: string
    item: ArchivedCodexSweepCandidate | null
  } | null> => {
    const match = CODEX_ARCHIVED_DATED_ROLLOUT_NAME.exec(fileName)
    if (!match) {
      return null
    }
    const stem = `${match[1]}/${match[2]}/${match[3]}/${fileName.replace(/\.zst$/, '')}`
    const filePath = join(archivedDir, fileName)
    const pathKey = norm(filePath)
    if (seenPaths.has(pathKey) || seenStems.has(stem)) {
      return null
    }
    const entry = await lstat(filePath).catch(() => null)
    if (!entry || !entry.isFile() || args.now - entry.mtimeMs < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
      return { stem, pathKey, item: null }
    }
    let cwd: string | null
    const cached = cwdCache.get(pathKey)
    if (cached && cached.mtimeMs === entry.mtimeMs && cached.size === entry.size) {
      cwd = cached.cwd
    } else {
      const header = await readRolloutHeader(filePath, args.signal)
      cwd = header.kind === 'settled' && header.cwd ? header.cwd : null
      if (header.kind === 'settled') {
        rememberCwd(pathKey, { mtimeMs: entry.mtimeMs, size: entry.size, cwd })
      }
    }
    return {
      stem,
      pathKey,
      item:
        cwd && matchesScope(cwd)
          ? {
              agent: 'codex',
              filePath,
              cwd,
              modifiedAt: new Date(entry.mtimeMs).toISOString(),
              executionHostId: LOCAL_EXECUTION_HOST_ID
            }
          : null
    }
  }

  const processRotated = async (
    archivedDir: string,
    dirKey: string,
    ordered: readonly string[],
    start: number,
    offset: number
  ): Promise<void> => {
    if (offset >= ordered.length || budget <= 0) {
      advanceCursor(dirKey, (start + offset) % ordered.length)
      return
    }
    args.signal?.throwIfAborted()
    const chunkSize = Math.min(YIELD_BATCH, budget, ordered.length - offset)
    const chunk = ordered.slice(offset, offset + chunkSize)
    const hits = await Promise.all(chunk.map((name) => inspectFile(archivedDir, name)))
    for (const hit of hits) {
      if (!hit) {
        continue
      }
      budget = Math.max(0, budget - 1)
      if (hit.item && !seenPaths.has(hit.pathKey) && !seenStems.has(hit.stem)) {
        seenPaths.add(hit.pathKey)
        seenStems.add(hit.stem)
        results.push(hit.item)
      }
    }
    const nextOffset = offset + chunkSize
    if (nextOffset < ordered.length && budget > 0) {
      await yieldMacrotask()
      return processRotated(archivedDir, dirKey, ordered, start, nextOffset)
    }
    advanceCursor(dirKey, (start + nextOffset) % ordered.length)
  }

  const homeStart = homeCursor % args.homes.length
  let nextHomeCursor = (homeStart + 1) % args.homes.length
  const scanHome = async (step: number): Promise<void> => {
    if (step >= args.homes.length || budget <= 0) {
      return
    }
    args.signal?.throwIfAborted()
    const index = (homeStart + step) % args.homes.length
    const home = args.homes[index]
    const realHome = homeRealPaths[index]
    if (!realHome || wslDistroRoot(home)) {
      return scanHome(step + 1)
    }
    const archivedDir = join(home, 'archived_sessions')
    const realArchived = await realOutsideWsl(archivedDir)
    if (!realArchived || isProtected(realHome) || isProtected(realArchived)) {
      return scanHome(step + 1)
    }
    const dirKey = norm(realArchived)
    if (inspectedDirs.has(dirKey)) {
      return scanHome(step + 1)
    }
    inspectedDirs.add(dirKey)
    const names = await readdir(archivedDir).catch(() => null)
    if (names && names.length > 0) {
      const matching = names.filter((n) => CODEX_ARCHIVED_DATED_ROLLOUT_NAME.test(n)).sort()
      if (matching.length > 0) {
        const start = (dirCursor.get(dirKey) ?? 0) % matching.length
        const ordered = [...matching.slice(start), ...matching.slice(0, start)]
        await processRotated(archivedDir, dirKey, ordered, start, 0)
        if (budget <= 0) {
          nextHomeCursor = (index + 1) % args.homes.length
        }
      }
    }
    return scanHome(step + 1)
  }

  await scanHome(0)
  homeCursor = nextHomeCursor
  return results
}

/** Wraps AI Vault session listing with one sweep-cached bounded pass over `archived_sessions/`. */
export function createHostChatHistorySessionLister(
  listCodexHomes: () => Promise<RolloutHomes>,
  now: number
) {
  let cachedArchived: Promise<ArchivedCodexSweepCandidate[]> | null = null
  return async (scopePaths: string[], scanSignal?: AbortSignal) => {
    const listed = (
      await listAiVaultSessions(
        { unlimited: true, scopePaths, scopeOnly: true, includeArchived: true },
        { signal: scanSignal }
      )
    ).sessions
    cachedArchived ??= listCodexHomes()
      .then((homes) =>
        listBoundedArchivedCodexSessions({
          homes: homes.homes,
          protectedRoots: homes.protectedRoots,
          existingFilePaths: [],
          now,
          signal: scanSignal
        })
      )
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }
        return []
      })
    const archivedAll = await cachedArchived
    const listedPaths = new Set(listed.map((s) => norm(s.filePath)))
    const archived = archivedAll.filter(
      (s) =>
        !listedPaths.has(norm(s.filePath)) &&
        (scopePaths.length === 0 || scopePaths.some((scope) => isPathInsideOrEqual(scope, s.cwd)))
    )
    return [...listed, ...archived]
  }
}
