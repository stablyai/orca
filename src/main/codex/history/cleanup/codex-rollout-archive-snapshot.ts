import { readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'

export type ResolvedRoot = { kind: 'path'; path: string } | { kind: 'failed' }

export type ArchivedRootSnapshot = {
  path: string
  stamp: string | null
  rolloutNames: ReadonlySet<string>
}

export type PreScanArchiveSnapshots = {
  complete: boolean
  snapshotsByPath: Map<string, ArchivedRootSnapshot>
  rawToPrePath: Map<string, string>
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

function isNotDirectoryError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR'
}

export async function statArchiveDirStamp(path: string): Promise<string | null> {
  try {
    const info = await stat(path, { bigint: true })
    return `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`
  } catch {
    return null
  }
}

/**
 * Names-only pre-scan snapshot of existing `archived_sessions/` directories taken before walking
 * `sessions/`. Does not cache symlink resolutions so Phase 2 still follows root symlink changes.
 */
export async function snapshotArchivedRolloutRoots(args: {
  homes: readonly string[]
  resolvedRoots: ReadonlyMap<string, { kind: 'path'; path: string } | { kind: 'failed' }>
  scannedRoots: Map<string, boolean>
  onIncomplete: (reason: 'readError' | 'archiveRestoredDuringScan') => void
  signal?: AbortSignal
}): Promise<PreScanArchiveSnapshots> {
  let complete = true
  const snapshotsByPath = new Map<string, ArchivedRootSnapshot>()
  const rawToPrePath = new Map<string, string>()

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
    rawToPrePath.set(rawRoot, realPath)
    if (args.scannedRoots.has(realPath) || snapshotsByPath.has(realPath)) {
      continue
    }
    const stamp = await statArchiveDirStamp(realPath)
    let names: string[]
    try {
      names = await readdir(realPath)
    } catch (error) {
      if (isNotDirectoryError(error)) {
        rawToPrePath.delete(rawRoot)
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
    snapshotsByPath.set(realPath, { path: realPath, stamp, rolloutNames })
  }

  return { complete, snapshotsByPath, rawToPrePath }
}

/** Detects restores or archive/restore round trips between the pre-scan snapshot and Phase 2. */
export function hasArchivedRootMutation(args: {
  before: ArchivedRootSnapshot | undefined
  afterStamp: string | null
  afterRolloutNames: ReadonlySet<string>
  nonFileTopLevelNames: ReadonlySet<string>
  incompleteRolloutIds: ReadonlySet<string>
  seen: ReadonlySet<string>
}): boolean {
  const {
    before,
    afterStamp,
    afterRolloutNames,
    nonFileTopLevelNames,
    incompleteRolloutIds,
    seen
  } = args
  if (!before) {
    // A brand-new `archived_sessions/` dir that is already empty in Phase 2 may have hosted a
    // mid-scan archive/restore round trip.
    return afterRolloutNames.size === 0
  }
  for (const name of before.rolloutNames) {
    const id = codexPhysicalRolloutId(name)
    if (
      id !== null &&
      !seen.has(id) &&
      !nonFileTopLevelNames.has(name) &&
      !incompleteRolloutIds.has(id)
    ) {
      return true
    }
  }
  const dirChanged = before.stamp !== null && afterStamp !== null && before.stamp !== afterStamp
  if (!dirChanged) {
    return false
  }
  for (const name of afterRolloutNames) {
    if (!before.rolloutNames.has(name)) {
      return false
    }
  }
  return true
}

/** Checks pre-scan archived roots whose raw path vanished or switched symlink target mid-scan. */
export function findUnseenSwitchedArchiveRoots(args: {
  archiveSnapshot: PreScanArchiveSnapshots
  finalPathByRawRoot: ReadonlyMap<string, string | null>
  seen: ReadonlySet<string>
}): string[] {
  const unseenPaths: string[] = []
  for (const [rawRoot, prePath] of args.archiveSnapshot.rawToPrePath) {
    if (args.finalPathByRawRoot.get(rawRoot) === prePath) {
      continue
    }
    const before = args.archiveSnapshot.snapshotsByPath.get(prePath)
    if (!before) {
      continue
    }
    for (const name of before.rolloutNames) {
      const id = codexPhysicalRolloutId(name)
      if (id && !args.seen.has(id)) {
        unseenPaths.push(prePath)
        break
      }
    }
  }
  return unseenPaths
}
