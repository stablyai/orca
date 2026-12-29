import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { removeStaleDurableWriteTempFiles } from '../../filesystem/durable-file-write'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { ActiveViewPreference } from '../preferences/active-view-preference'
import {
  getProfileTerminalScrollbackSnapshotRoot,
  type TerminalScrollbackSnapshotStorage
} from '../../pty/scrollback/terminal-scrollback-snapshots'
import { ProtectedSecretPersistence } from '../../credentials/protected-secret-persistence'
import { getDataFile, getGithubCacheFile } from './user-data-path'
import { dirname, join } from 'node:path'
import { STALE_DURABLE_WRITE_TEMP_AGE_MS } from '../tracking-repos/worktree-metadata-normalization'
import type { AutomationStorageAuthority } from '../scheduling-automations/automation-owner-projection'
import type { ProfileStatePersistenceAuthority } from './profile-writing/profile-state-authority'
import { AutomationListCache } from './automation-state/automation-list-cache'
import { AutomationRunsChangeTracker } from './automation-state/automation-runs-change-tracker'
import { resolveNewPaneShellPath } from '../migrating-orcad-catalog/terminal-history/orcad-shell-history-installer'
import { OrcadTerminalRestoreHintStore } from '../migrating-orcad-catalog/terminal-history/orcad-terminal-restore-hint-store'
import { RetainedMigrationScrollback } from '../migrating-orcad-catalog/source/scrollback/retained-migration-scrollback'
import { GithubCachePersistence } from './github-cache/github-cache-persistence'
import { ProfileLoadFindings } from './profile-loading/profile-load-findings'
import { SettingsListeners } from './profile-preferences/settings-listeners'
import { PendingProfileWork } from './profile-writing/pending-profile-work'
import { ProfileSaveTimer } from './profile-writing/profile-save-timer'
import { ProfileWriteAdmission } from './profile-writing/profile-write-admission'
import { ProfileWriteListeners } from './profile-writing/profile-write-listeners'
import { UnsavedProfileChanges } from './profile-writing/unsaved-profile-changes'
import { PtyBindingGenerations } from './terminal-bindings/pty-binding-generations'
import { HeldLayouts } from './workspace-sessions/held-layouts'

export type DurableProfileStateMutation<T> = {
  value: T
  /** if-dirty fences prior changes without rewriting a durable generation. */
  persist?: boolean | 'if-dirty'
  rollback?: () => void
  rollbackOnIndeterminate?: boolean
  /** Absent means any host may have changed; otherwise notify only listed partitions. */
  writtenHostIds?: readonly WorkspaceSessionPartitionId[]
  /** The workspaces a listed host's write changed; a listed host absent here may have changed any. */
  writtenWorkspaces?: ReadonlyMap<WorkspaceSessionPartitionId, ReadonlySet<string>>
}

/**
 * Return type for opt-in batchable durable mutations (`{ batchable: true }`, without
 * `keepOnWriteFailure`).
 *
 * Exact-reference rule: every mutating branch MUST provide a `rollback` that restores the exact
 * object references this mutation replaced so reverse-order chunk rollback leaves memory identical
 * to before the chunk. Non-mutating refusals (`persist: false`) and durability-only no-op fences
 * (`persist: 'if-dirty'`) have nothing to roll back.
 */
export type BatchableDurableProfileStateMutation<T> =
  | (DurableProfileStateMutation<T> & {
      /** Must restore the exact object references this mutation replaced ("exact-reference rule"). */
      rollback: () => void
    })
  | (DurableProfileStateMutation<T> & {
      /** Reserved for non-mutating refusals (`false`) and non-mutating durability fences (`'if-dirty'`). */
      persist: false | 'if-dirty'
      rollback?: () => void
    })

export type BatchableDurableMutationOptions = {
  /** Opt into main-owned group commit; requires exact-reference rollback on every mutating branch. */
  batchable: true
  keepOnWriteFailure?: false
}

export type KeepOnWriteFailureDurableMutationOptions = {
  batchable?: boolean
  /** Keep applied state on write failure (no rollback); batches only with other keepOnWriteFailure entries. */
  keepOnWriteFailure: true
}

export type SoloDurableMutationOptions = {
  batchable?: false
  keepOnWriteFailure?: false
  writeBehind?: false
}

export type WriteBehindDurableMutationOptions = {
  /** Commit in memory and reply immediately; coalesce disk persistence on an ordered write-behind queue. */
  writeBehind: true
  batchable?: false
  keepOnWriteFailure?: false
}

export type NonBatchableDurableMutationOptions =
  | SoloDurableMutationOptions
  | KeepOnWriteFailureDurableMutationOptions
  | WriteBehindDurableMutationOptions

export type DurableMutationOptions =
  | BatchableDurableMutationOptions
  | NonBatchableDurableMutationOptions

export type RunDurableMutationFn = {
  <T>(
    mutate: () => BatchableDurableProfileStateMutation<T>,
    options: BatchableDurableMutationOptions
  ): Promise<T>
  <T>(
    mutate: () => DurableProfileStateMutation<T>,
    options?: NonBatchableDurableMutationOptions
  ): Promise<T>
  <T>(
    mutate: () => BatchableDurableProfileStateMutation<T>,
    options?: DurableMutationOptions
  ): Promise<T>
}

export type StoreRuntimeOptions = {
  dataFile?: string
  storageAuthority?: AutomationStorageAuthority
  profileStateAuthority?: ProfileStatePersistenceAuthority
  paneShellPath?: (defaultShell: string | undefined) => string
  protectedSecrets?: ProtectedSecretPersistence
  /** A server sends no usage data and asks nobody, so its new profile stores no sharing choice. */
  leaveUsageSharingUnset?: boolean
  /** A server's own profile, whose paired clients read its views: it keeps their defaults, not the desktop's. */
  serverProfile?: boolean
}

/** The loaded profile and the parts that every store operation shares; each part owns its own state. */
export class StoreRuntimeState {
  readonly dataFile: string
  readonly storageAuthority: AutomationStorageAuthority
  readonly paneShellPath: (defaultShell: string | undefined) => string
  readonly leaveUsageSharingUnset: boolean
  readonly serverProfile: boolean
  readonly protectedSecrets: ProtectedSecretPersistence
  readonly terminalScrollbackSnapshotStorage: TerminalScrollbackSnapshotStorage
  readonly orcadMigrationBlobRoot: string
  readonly orcadTerminalRestoreHints: OrcadTerminalRestoreHintStore
  readonly staleGithubCacheTempCleanup: Promise<void>
  readonly staleProfileStateTempCleanup: Promise<void>

  readonly admission = new ProfileWriteAdmission()
  readonly changes = new UnsavedProfileChanges()
  readonly saveTimer = new ProfileSaveTimer()
  readonly pendingWork = new PendingProfileWork()
  readonly listeners = new ProfileWriteListeners()
  readonly settingsListeners = new SettingsListeners()
  readonly load = new ProfileLoadFindings()
  readonly automationList = new AutomationListCache()
  readonly automationRunsChanges = new AutomationRunsChangeTracker()
  readonly ptyBindingGenerations = new PtyBindingGenerations()
  readonly heldLayouts = new HeldLayouts()
  readonly migrationScrollback = new RetainedMigrationScrollback()
  readonly githubCache: GithubCachePersistence

  private loadedState: PersistedState | undefined
  private loadedActiveView: ActiveViewPreference | undefined
  private authority: ProfileStatePersistenceAuthority | undefined

  constructor(options: StoreRuntimeOptions = {}) {
    this.dataFile = options.dataFile ?? getDataFile()
    this.storageAuthority = options.storageAuthority ?? 'desktop'
    this.authority = options.profileStateAuthority
    this.paneShellPath = options.paneShellPath ?? resolveNewPaneShellPath
    this.leaveUsageSharingUnset = options.leaveUsageSharingUnset === true
    this.serverProfile = options.serverProfile === true
    this.protectedSecrets = options.protectedSecrets ?? new ProtectedSecretPersistence()
    this.githubCache = new GithubCachePersistence(
      this.dataFile,
      this.admission,
      () => this.state.githubCache
    )
    this.staleProfileStateTempCleanup = this.authority
      ? removeStaleDurableWriteTempFiles(this.dataFile, {
          minimumAgeMs: STALE_DURABLE_WRITE_TEMP_AGE_MS
        })
      : Promise.resolve()
    this.staleGithubCacheTempCleanup = removeStaleDurableWriteTempFiles(
      getGithubCacheFile(this.dataFile),
      { minimumAgeMs: STALE_DURABLE_WRITE_TEMP_AGE_MS }
    )
    const profileSnapshotRoot = getProfileTerminalScrollbackSnapshotRoot(this.dataFile)
    const legacySnapshotRoot = getProfileTerminalScrollbackSnapshotRoot(getDataFile())
    this.terminalScrollbackSnapshotStorage = {
      snapshotRoot: profileSnapshotRoot,
      fallbackSnapshotRoot: legacySnapshotRoot === profileSnapshotRoot ? null : legacySnapshotRoot
    }
    this.orcadMigrationBlobRoot = join(dirname(this.dataFile), 'orcad-migration-blobs')
    this.orcadTerminalRestoreHints = new OrcadTerminalRestoreHintStore(this.orcadMigrationBlobRoot)
  }

  /** The profile in memory; operations edit it in place and then schedule its save. */
  get state(): PersistedState {
    return loaded(this.loadedState)
  }

  get activeViewPreference(): ActiveViewPreference {
    return loaded(this.loadedActiveView)
  }

  get profileStateAuthority(): ProfileStatePersistenceAuthority | undefined {
    return this.authority
  }

  /** Load only: each load repair hands over the state it produced. */
  adoptLoadedState(state: PersistedState): void {
    this.loadedState = state
    this.loadedActiveView ??= new ActiveViewPreference(this.dataFile, state.ui?.activeView)
  }

  /** The worker authority could not run in this build, so saves continue on this one. */
  replaceRetiredAuthority(next: ProfileStatePersistenceAuthority): void {
    this.authority = next
  }
}

function loaded<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Profile state was read before it was loaded')
  }
  return value
}
