/**
 * Runs a journaled UNC Windows-drive conversion (D1c) at startup, before the profile loads, so the
 * window's first read already sees the drive paths. The profile is rewritten in one transaction,
 * which is the commit point: a failure before it drops the journal and changes nothing, and after
 * it each other store only goes forward, retried at the next startup.
 */
import { dirname } from 'node:path'
import { JournalSqlOwner } from '../../native-chat/agent-session-journal/journal-sql-owner'
import {
  prepareProfileProjectDomainChanges,
  type ProfileProjectDomainChanges
} from '../../orca-profiles/project-transfer/profile-project-domain-changes'
import {
  readProfileProjectTransferState,
  writeProfileProjectDomainChanges
} from '../../orca-profiles/project-transfer/profile-project-domain-state'
import { migrateProfileProjectTransferParticipant } from '../../orca-profiles/project-transfer/profile-project-transfer-migration'
import {
  listWslDriveUncConversionsForProfile,
  removeWslDriveUncConversion,
  writeWslDriveUncConversion,
  type WslDriveUncConversion
} from './wsl-drive-unc-conversion-journal'
import {
  wslDriveUncConversionStores,
  type WslDriveUncConversionStore
} from './wsl-drive-unc-conversion-stores'
import { wslHostsGateOpen } from '../host-lifecycle/wsl-host-gate'
import {
  isWslDriveUncConversionComplete,
  WSL_DRIVE_UNC_WORKTREE_LINKS_STEP
} from './wsl-drive-unc-conversion-renderer'
import { getHistoryRoot, listWslHistoryRoots } from '../../pty/history/terminal-history-paths'
import { orchestrationDbFile } from '../../runtime/orchestration/db/orchestration-db-file'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-host-database'
import { rewriteWslDriveUncState } from './wsl-drive-unc-state-rewrite'
import { WSL_DRIVE_UNC_STATE_DISPOSITIONS } from '../../../shared/wsl-move/wsl-drive-unc-state-dispositions'
import { applyWslDriveUncWorktreeLinks, type WorktreeLinkIo } from './wsl-drive-unc-worktree-links'

export type WslDriveUncConversionStartupDeps = {
  /** Where the journal lives. */
  userDataPath: string
  /** Where the profiles live. */
  profileUserDataPath: string
  profileId: string
  stores: readonly WslDriveUncConversionStore[]
  now?: () => Date
  /** Before each step that may take a while: a supervised backend core reports it is not stuck. */
  onProgress?: () => void
  worktreeLinkIo?: WorktreeLinkIo
}

// A drive still missing after a week isn't coming back for this conversion.
const WORKTREE_LINKS_PENDING_LIMIT_MS = 7 * 24 * 60 * 60 * 1000

export type WslDriveUncConversionOutcome =
  | { migrationId: string; outcome: 'converted'; repoIds: string[]; folderWorkspaceIds: string[] }
  /** The profile could not be rewritten; nothing changed, and the panes stay asleep. */
  | { migrationId: string; outcome: 'rolled-back'; detail: string }
  /** The profile is converted; `store` failed and retries at the next startup. */
  | { migrationId: string; outcome: 'resuming'; store: string; detail: string }

export async function runWslDriveUncConversionsAtStartup(
  deps: WslDriveUncConversionStartupDeps
): Promise<WslDriveUncConversionOutcome[]> {
  const outcomes: WslDriveUncConversionOutcome[] = []
  // Another profile's conversion waits, journaled, until that profile starts.
  for (const record of listWslDriveUncConversionsForProfile(deps.userDataPath, deps.profileId)) {
    outcomes.push(await runOne(deps, record))
  }
  return outcomes
}

async function runOne(
  deps: WslDriveUncConversionStartupDeps,
  initial: WslDriveUncConversion
): Promise<WslDriveUncConversionOutcome> {
  const { migrationId } = initial
  let record = initial
  if (record.phase === 'prepared') {
    deps.onProgress?.()
    try {
      record = rewriteProfile(deps, record)
    } catch (error) {
      removeWslDriveUncConversion(deps.userDataPath, migrationId)
      return { migrationId, outcome: 'rolled-back', detail: describe(error) }
    }
    // Past the commit, so never a rollback: if this write fails the journal stays 'prepared', and
    // the next startup's rewrite is idempotent.
    try {
      record = update(deps, record, { phase: 'profile-rewritten' })
    } catch (error) {
      return { migrationId, outcome: 'resuming', store: 'journal', detail: describe(error) }
    }
  }
  // Past the commit Orca's Git for Windows owns the project, so it must follow its worktrees. A
  // failed link is retried at the next startup and never holds back the stores.
  if (
    record.worktreeLinks?.length &&
    !record.rewrittenStores.includes(WSL_DRIVE_UNC_WORKTREE_LINKS_STEP)
  ) {
    deps.onProgress?.()
    const pending = await applyWslDriveUncWorktreeLinks(record.worktreeLinks, deps.worktreeLinkIo)
    const now = deps.now?.() ?? new Date()
    const since = record.worktreeLinksPendingSince
    const sinceMs = since === undefined ? now.getTime() : Date.parse(since)
    // An unreadable start time counts as long past.
    const expired =
      pending.length > 0 &&
      (!Number.isFinite(sinceMs) || now.getTime() - sinceMs > WORKTREE_LINKS_PENDING_LIMIT_MS)
    if (expired) {
      console.warn('[wsl-drive-unc] Dropped worktree links pending since', since)
    }
    // Settled pairs leave the journal, so a later startup never reads them again.
    record = update(
      deps,
      record,
      pending.length === 0 || expired
        ? {
            worktreeLinks: pending,
            rewrittenStores: [...record.rewrittenStores, WSL_DRIVE_UNC_WORKTREE_LINKS_STEP]
          }
        : { worktreeLinks: pending, worktreeLinksPendingSince: since ?? now.toISOString() }
    )
  }
  const worktreeIds = new Map(record.worktreeIds)
  for (const store of deps.stores) {
    if (record.rewrittenStores.includes(store.id)) {
      continue
    }
    deps.onProgress?.()
    try {
      await store.run(worktreeIds)
    } catch (error) {
      return { migrationId, outcome: 'resuming', store: store.id, detail: describe(error) }
    }
    record = update(deps, record, { rewrittenStores: [...record.rewrittenStores, store.id] })
  }
  // The window's stores record themselves once it opens (wsl-drive-unc-conversion-renderer.ts).
  if (isWslDriveUncConversionComplete(record)) {
    removeWslDriveUncConversion(deps.userDataPath, migrationId)
  }
  return {
    migrationId,
    outcome: 'converted',
    repoIds: record.repoIds,
    folderWorkspaceIds: record.folderWorkspaceIds
  }
}

/**
 * Idempotent: a profile already rewritten (a crash after its commit) rewrites to itself, and the
 * id map was journaled before the commit, so the other stores still get it. Ends at the commit.
 */
function rewriteProfile(
  deps: WslDriveUncConversionStartupDeps,
  record: WslDriveUncConversion
): WslDriveUncConversion {
  const read = readProfileProjectTransferState(deps.profileId, deps.profileUserDataPath)
  const snapshot =
    read.revision === undefined
      ? migrateProfileProjectTransferParticipant(deps.profileId, deps.profileUserDataPath, read)
      : read
  if (snapshot.revision === undefined || !snapshot.documents) {
    throw new Error('wsl_drive_unc_profile_not_sqlite')
  }
  const { state, worktreeIds } = rewriteWslDriveUncState(snapshot.state, record)
  const known = new Map(record.worktreeIds)
  const merged = new Map([...known, ...worktreeIds])
  let current = record
  if (merged.size !== known.size) {
    current = update(deps, current, { worktreeIds: [...merged] })
  }
  // Only the rewritten fields, from their stored documents: nothing else is reserialized.
  const values: Record<string, unknown> = Object.fromEntries(
    snapshot.documents.map((document) => [document.domain, document.value])
  )
  for (const field of Object.keys(WSL_DRIVE_UNC_STATE_DISPOSITIONS)) {
    if (isStateKey(field, state) && state[field] !== snapshot.state[field]) {
      values[field] = state[field]
    }
  }
  const changes: ProfileProjectDomainChanges = prepareProfileProjectDomainChanges(
    snapshot.revision,
    snapshot.documents,
    values
  )
  if (changes.replacements.length > 0) {
    writeProfileProjectDomainChanges(deps.profileId, deps.profileUserDataPath, changes)
  }
  return current
}

function isStateKey<T extends object>(field: string, state: T): field is Extract<keyof T, string> {
  return Object.hasOwn(state, field)
}

function update(
  deps: WslDriveUncConversionStartupDeps,
  record: WslDriveUncConversion,
  changes: Partial<
    Pick<
      WslDriveUncConversion,
      'phase' | 'worktreeIds' | 'rewrittenStores' | 'worktreeLinks' | 'worktreeLinksPendingSince'
    >
  >
): WslDriveUncConversion {
  const next = { ...record, ...changes, updatedAt: (deps.now?.() ?? new Date()).toISOString() }
  writeWslDriveUncConversion(deps.userDataPath, next)
  return next
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Startup, before the profile store opens: with nothing journaled it only lists one directory.
 * Never throws; a conversion it can't finish stays journaled for the next startup. Only Windows
 * starts a conversion, but the journal alone says one is due, so this runs on any platform.
 */
export async function runPendingWslDriveUncConversions(paths: {
  userDataPath: string
  profileUserDataPath: string
  profileId: string
  onProgress?: () => void
}): Promise<void> {
  if (!wslHostsGateOpen()) {
    return
  }
  let outcomes: WslDriveUncConversionOutcome[] = []
  try {
    if (listWslDriveUncConversionsForProfile(paths.userDataPath, paths.profileId).length === 0) {
      return
    }
    outcomes = await runWslDriveUncConversionsAtStartup({
      ...paths,
      stores: wslDriveUncConversionStores(
        {
          daemonHistoryDir: getHistoryRoot(),
          shellHistoryRoots: [getHistoryRoot(), ...listWslHistoryRoots()],
          orchestrationDatabasePath: orchestrationDbFile(paths.userDataPath)
        },
        (ids) => rewriteChatJournal(journalDomainDatabasePath(paths.profileUserDataPath), ids)
      )
    })
  } catch (error) {
    console.warn('[wsl-drive-unc] Could not run a pending conversion:', describe(error))
  }
  for (const outcome of outcomes) {
    if (outcome.outcome !== 'converted') {
      console.warn('[wsl-drive-unc] Conversion did not finish:', outcome)
    }
  }
}

/** Startup hands the database to the runtime only after this owner has physically exited. */
async function rewriteChatJournal(
  databasePath: string,
  ids: ReadonlyMap<string, string>
): Promise<void> {
  if (ids.size === 0) {
    return
  }
  const owner = await JournalSqlOwner.start(databasePath, dirname(databasePath))
  try {
    if (await owner.opened()) {
      throw new Error('chat workspace conversion requires a writable journal')
    }
    const result = await owner.maintain({ kind: 'wsl-workspace-rekey', worktreeIds: [...ids] })
    if (result !== true) {
      throw new Error('chat workspace conversion did not complete')
    }
  } finally {
    await owner.close()
  }
}
