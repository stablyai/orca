import { lstat } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { getErrorCode, type GitWorktreeExecOptions } from '../worktree-operation-options'
import {
  canonicalizePreparationCommonDirKey,
  normalizePreparationAdminEntryKey,
  normalizePreparationAdminPathKey,
  parsePreparationAdminEntryFromGitDir,
  parsePreparationAdminEntryFromLockPath
} from './worktree-preparation-admin-path'
import {
  bindPreparationAdminLockPath,
  deletePreparationAdminRecord,
  getPreparationAdminRecord,
  nextPreparationAdminToken,
  recordsByLockPath,
  storePreparationAdminRecord,
  transitionPreparationAdminToDiscarded,
  type TrackedPreparationAdminRecord
} from './worktree-preparation-admin-state'

export {
  _resetPreparationAdminRegistryForTests,
  hasOnlyTrackedPreparationAdminEntries,
  PREPARATION_ADMIN_DISCARD_RETENTION_MS,
  PREPARATION_ADMIN_TRAILING_EVENT_GRACE_MS,
  shouldSuppressPreparationAdminEvent
} from './worktree-preparation-admin-state'

export type TrackedPreparationAdminHandle = {
  readonly commonDirKey: string
  readonly entryKey: string
  readonly token: number
}

export type TrackedPreparationDiscardHandle = TrackedPreparationAdminHandle & {
  readonly existedBefore: boolean
  readonly previousCreatedFinishedAt: number | null
  readonly previousSettledAt: number | null
}

function createRecord(
  commonDirKey: string,
  entryKey: string,
  state: TrackedPreparationAdminRecord['state'],
  now: number | null = null
): TrackedPreparationAdminRecord {
  return {
    commonDirKey,
    entryKey,
    state,
    token: nextPreparationAdminToken(),
    createdFinishedAt: now,
    settledAt: now,
    discardedAt: null
  }
}

export async function beginTrackedPreparationAdminCreate(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<TrackedPreparationAdminHandle | null> {
  const hostRepo = resolveWorktreeHostPath(repoPath, options)
  const commonDir = hostRepo
    ? await resolveGitCommonDirectory(hostRepo, options).catch(() => null)
    : null
  if (!commonDir) {
    return null
  }
  const entryName = (isWindowsAbsolutePathLike(worktreePath) ? win32 : posix).basename(worktreePath)
  if (!entryName || entryName === '.' || entryName === '..') {
    return null
  }
  // Never pre-register an admin directory that already exists on disk.
  try {
    await lstat(toHostFilesystemPath(join(commonDir, 'worktrees', entryName)))
    return null
  } catch (error) {
    const code = getErrorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return null
    }
  }
  const commonDirKey = await canonicalizePreparationCommonDirKey(commonDir)
  const entryKey = normalizePreparationAdminEntryKey(entryName)
  const record = createRecord(commonDirKey, entryKey, 'creating')
  storePreparationAdminRecord(record)
  return { commonDirKey, entryKey, token: record.token }
}

export async function confirmTrackedPreparationAdminCreate(
  handle: TrackedPreparationAdminHandle | null,
  lockPath: string
): Promise<void> {
  const parsed = parsePreparationAdminEntryFromLockPath(lockPath)
  if (!parsed) {
    cancelTrackedPreparationAdminCreate(handle)
    return
  }
  const commonDirKey = await canonicalizePreparationCommonDirKey(parsed.commonDir)
  const entryKey = normalizePreparationAdminEntryKey(parsed.entryName)
  const now = Date.now()
  if (handle && (handle.commonDirKey !== commonDirKey || handle.entryKey !== entryKey)) {
    cancelTrackedPreparationAdminCreate(handle)
  }
  const existing = getPreparationAdminRecord(commonDirKey, entryKey)
  if (handle && existing && existing.token === handle.token) {
    existing.state = 'ready'
    existing.createdFinishedAt = now
    existing.settledAt = now
    existing.discardedAt = null
    bindPreparationAdminLockPath(existing, lockPath)
    return
  }
  const record = createRecord(commonDirKey, entryKey, 'ready', now)
  storePreparationAdminRecord(record)
  bindPreparationAdminLockPath(record, lockPath)
}

export function cancelTrackedPreparationAdminCreate(
  handle: TrackedPreparationAdminHandle | null
): void {
  const current = handle && getPreparationAdminRecord(handle.commonDirKey, handle.entryKey)
  if (current && handle && current.token === handle.token) {
    deletePreparationAdminRecord(current)
  }
}

export function markTrackedPreparationAdminCreateFailed(
  handle: TrackedPreparationAdminHandle | null
): void {
  const current = handle && getPreparationAdminRecord(handle.commonDirKey, handle.entryKey)
  if (current && handle && current.token === handle.token) {
    const now = Date.now()
    current.settledAt = now
    transitionPreparationAdminToDiscarded(current, now, now)
  }
}

export async function beginTrackedPreparationAdminRefreshByLockPath(
  lockPath: string
): Promise<TrackedPreparationAdminHandle | null> {
  const bound = recordsByLockPath.get(normalizePreparationAdminPathKey(lockPath))
  if (bound && bound.state !== 'discarding' && bound.state !== 'discarded') {
    bound.state = 'refreshing'
    return { commonDirKey: bound.commonDirKey, entryKey: bound.entryKey, token: bound.token }
  }
  const parsed = parsePreparationAdminEntryFromLockPath(lockPath)
  if (!parsed) {
    return null
  }
  const commonDirKey = await canonicalizePreparationCommonDirKey(parsed.commonDir)
  const entryKey = normalizePreparationAdminEntryKey(parsed.entryName)
  const existing = getPreparationAdminRecord(commonDirKey, entryKey)
  if (existing && existing.state !== 'discarding' && existing.state !== 'discarded') {
    existing.state = 'refreshing'
    bindPreparationAdminLockPath(existing, lockPath)
    return { commonDirKey, entryKey, token: existing.token }
  }
  const record = createRecord(commonDirKey, entryKey, 'refreshing')
  storePreparationAdminRecord(record)
  bindPreparationAdminLockPath(record, lockPath)
  return { commonDirKey, entryKey, token: record.token }
}

export function finishTrackedPreparationAdminRefresh(
  handle: TrackedPreparationAdminHandle | null
): void {
  const current = handle && getPreparationAdminRecord(handle.commonDirKey, handle.entryKey)
  if (current && handle && current.token === handle.token && current.state === 'refreshing') {
    current.state = 'ready'
    current.settledAt = Date.now()
  }
}

export async function beginTrackedPreparationAdminDiscard(
  gitDir: string
): Promise<TrackedPreparationDiscardHandle | null> {
  const parsed = parsePreparationAdminEntryFromGitDir(gitDir)
  if (!parsed) {
    return null
  }
  const commonDirKey = await canonicalizePreparationCommonDirKey(parsed.commonDir)
  const entryKey = normalizePreparationAdminEntryKey(parsed.entryName)
  const existing = getPreparationAdminRecord(commonDirKey, entryKey)
  const existedBefore = Boolean(existing && existing.state !== 'discarded')
  const previousCreatedFinishedAt = existing?.createdFinishedAt ?? null
  const previousSettledAt = existing?.settledAt ?? null
  const record: TrackedPreparationAdminRecord = {
    commonDirKey,
    entryKey,
    state: 'discarding',
    token: nextPreparationAdminToken(),
    createdFinishedAt: previousCreatedFinishedAt,
    settledAt: previousSettledAt,
    discardedAt: null
  }
  storePreparationAdminRecord(record)
  return {
    commonDirKey,
    entryKey,
    token: record.token,
    existedBefore,
    previousCreatedFinishedAt,
    previousSettledAt
  }
}

export function finishTrackedPreparationAdminDiscard(
  handle: TrackedPreparationDiscardHandle | null,
  removed = true
): void {
  const current = handle && getPreparationAdminRecord(handle.commonDirKey, handle.entryKey)
  if (!current || !handle || current.token !== handle.token) {
    return
  }
  if (removed) {
    transitionPreparationAdminToDiscarded(current, Date.now())
  } else if (current.state === 'discarding') {
    if (handle.existedBefore) {
      current.state = 'ready'
      current.createdFinishedAt = handle.previousCreatedFinishedAt
      current.settledAt = Date.now()
    } else {
      deletePreparationAdminRecord(current)
    }
  }
}

export async function withTrackedPreparationAdminDiscard<T>(
  gitDir: string | null,
  suppressWatcherEvents: boolean,
  isAdminAbsent: () => Promise<boolean>,
  run: () => Promise<T>
): Promise<T> {
  const handle =
    suppressWatcherEvents && gitDir ? await beginTrackedPreparationAdminDiscard(gitDir) : null
  try {
    return await run()
  } finally {
    if (handle) {
      finishTrackedPreparationAdminDiscard(handle, await isAdminAbsent().catch(() => false))
    }
  }
}

export async function markTrackedPreparationAdminDiscardedByLockPath(
  lockPath: string
): Promise<void> {
  const bound = recordsByLockPath.get(normalizePreparationAdminPathKey(lockPath))
  if (bound) {
    transitionPreparationAdminToDiscarded(bound, Date.now())
    return
  }
  const parsed = parsePreparationAdminEntryFromLockPath(lockPath)
  if (!parsed) {
    return
  }
  const commonDirKey = await canonicalizePreparationCommonDirKey(parsed.commonDir)
  const existing = getPreparationAdminRecord(
    commonDirKey,
    normalizePreparationAdminEntryKey(parsed.entryName)
  )
  if (existing && existing.state !== 'discarded') {
    transitionPreparationAdminToDiscarded(existing, Date.now())
  }
}

export function untrackPreparationAdminEntryByLockPathSync(lockPath: string): void {
  const bound = recordsByLockPath.get(normalizePreparationAdminPathKey(lockPath))
  if (bound) {
    deletePreparationAdminRecord(bound)
  }
  const parsed = parsePreparationAdminEntryFromLockPath(lockPath)
  if (!parsed) {
    return
  }
  const direct = getPreparationAdminRecord(
    normalizePreparationAdminPathKey(parsed.commonDir),
    normalizePreparationAdminEntryKey(parsed.entryName)
  )
  if (direct) {
    deletePreparationAdminRecord(direct)
  }
}

export async function untrackPreparationAdminEntryByLockPath(lockPath: string): Promise<void> {
  untrackPreparationAdminEntryByLockPathSync(lockPath)
  const parsed = parsePreparationAdminEntryFromLockPath(lockPath)
  if (!parsed) {
    return
  }
  const commonDirKey = await canonicalizePreparationCommonDirKey(parsed.commonDir)
  const canonical = getPreparationAdminRecord(
    commonDirKey,
    normalizePreparationAdminEntryKey(parsed.entryName)
  )
  if (canonical) {
    deletePreparationAdminRecord(canonical)
  }
}
