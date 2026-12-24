import { readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'

export type ResolvedRoot = { kind: 'path'; path: string } | { kind: 'failed' }

export type ArchivedRootSnapshot = {
  path: string
  rolloutNames: ReadonlySet<string>
}

export type PreScanArchiveSnapshots = {
  complete: boolean
  snapshotsByPath: Map<string, ArchivedRootSnapshot>
}

export async function resolveCodexSubdirRoot(args: {
  home: string
  subdir: 'sessions' | 'archived_sessions'
  resolvedRoots: Map<string, ResolvedRoot>
  onReadError: () => void
}): Promise<ResolvedRoot | { kind: 'absent' }> {
  const rawRoot = join(args.home, args.subdir)
  const cached = args.resolvedRoots.get(rawRoot)
  if (cached !== undefined) {
    return cached
  }
  try {
    const resolved: ResolvedRoot = { kind: 'path', path: await realpath(rawRoot) }
    args.resolvedRoots.set(rawRoot, resolved)
    return resolved
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { kind: 'absent' }
    }
    const failed: ResolvedRoot = { kind: 'failed' }
    args.resolvedRoots.set(rawRoot, failed)
    args.onReadError()
    return failed
  }
}

export async function resolveCodexSubdirRoots(args: {
  homes: readonly string[]
  subdir: 'sessions' | 'archived_sessions'
  resolvedRoots: Map<string, ResolvedRoot>
  onReadError: () => void
  signal?: AbortSignal
}): Promise<{ paths: Set<string>; complete: boolean }> {
  let complete = true
  const paths = new Set<string>()
  for (const home of args.homes) {
    args.signal?.throwIfAborted()
    const resolved = await resolveCodexSubdirRoot({ ...args, home })
    if (resolved.kind === 'path') {
      paths.add(resolved.path)
    } else if (resolved.kind === 'failed') {
      complete = false
    }
  }
  return { paths, complete }
}

function isNotDirectoryError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR'
}

/**
 * Names-only pre-scan snapshot of existing `archived_sessions/` directories taken before walking
 * `sessions/`. Does not cache symlink resolutions so Phase 2 still follows root symlink changes.
 */
export async function snapshotArchivedRolloutRoots(args: {
  homes: readonly string[]
  resolvedRoots: ReadonlyMap<string, ResolvedRoot>
  scannedRoots: Map<string, boolean>
  onIncomplete: (reason: 'readError' | 'archiveRestoredDuringScan') => void
  signal?: AbortSignal
}): Promise<PreScanArchiveSnapshots> {
  let complete = true
  const snapshotsByPath = new Map<string, ArchivedRootSnapshot>()

  for (const home of args.homes) {
    args.signal?.throwIfAborted()
    const rawRoot = join(home, 'archived_sessions')
    const priorResolved = args.resolvedRoots.get(rawRoot)
    if (priorResolved?.kind === 'failed') {
      complete = false
      continue
    }
    if (priorResolved?.kind === 'path' && args.scannedRoots.has(priorResolved.path)) {
      continue
    }
    let realPath: string
    try {
      realPath = await realpath(rawRoot)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      args.onIncomplete('readError')
      complete = false
      continue
    }
    if (args.scannedRoots.has(realPath) || snapshotsByPath.has(realPath)) {
      continue
    }
    let names: string[]
    try {
      names = await readdir(realPath)
    } catch (error) {
      if (isNotDirectoryError(error)) {
        continue
      }
      args.scannedRoots.set(realPath, false)
      args.onIncomplete(isDefinitiveAbsence(error) ? 'archiveRestoredDuringScan' : 'readError')
      complete = false
      continue
    }
    const rolloutNames = new Set<string>()
    for (const name of names) {
      if (codexPhysicalRolloutId(name) !== null) {
        rolloutNames.add(name)
      }
    }
    snapshotsByPath.set(realPath, { path: realPath, rolloutNames })
  }

  return { complete, snapshotsByPath }
}

/** Detects pre-scan archived rollouts that were not settled into `seen` during the sweep. */
export function hasMissingPreScanArchivedRollout(args: {
  before: ArchivedRootSnapshot | undefined
  linklessTopLevelNames: ReadonlySet<string>
  incompleteRolloutIds: ReadonlySet<string>
  seen: ReadonlySet<string>
}): boolean {
  const { before, linklessTopLevelNames, incompleteRolloutIds, seen } = args
  if (!before) {
    return false
  }
  for (const name of before.rolloutNames) {
    const id = codexPhysicalRolloutId(name)
    if (
      id !== null &&
      !seen.has(id) &&
      !linklessTopLevelNames.has(name) &&
      !incompleteRolloutIds.has(id)
    ) {
      return true
    }
  }
  return false
}

/**
 * Checks unique pre-scan archived roots that Phase 2 did not reconcile (e.g. switched symlink,
 * removed archive dir, or an archive root aliased to a `sessions/` root already walked in Phase 1).
 */
export function findUnseenUnwalkedArchiveRoots(args: {
  archiveSnapshot: PreScanArchiveSnapshots
  reconciledArchivedRoots: ReadonlySet<string>
  linklessTopLevelNamesByRoot?: ReadonlyMap<string, ReadonlySet<string>>
  seen: ReadonlySet<string>
}): string[] {
  const unseenPaths: string[] = []
  for (const [prePath, before] of args.archiveSnapshot.snapshotsByPath) {
    if (args.reconciledArchivedRoots.has(prePath)) {
      continue
    }
    const linklessNames = args.linklessTopLevelNamesByRoot?.get(prePath)
    for (const name of before.rolloutNames) {
      const id = codexPhysicalRolloutId(name)
      if (id && !args.seen.has(id) && !linklessNames?.has(name)) {
        unseenPaths.push(prePath)
        break
      }
    }
  }
  return unseenPaths
}
