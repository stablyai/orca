import { existsSync } from 'node:fs'
import type {
  ProfileStateAuthority,
  ProfileStateAuthorityInitialState,
  ProfileStateDomainReplacement,
  ProfileStateMaintenance
} from '../loading-store/profile-writing/profile-state-authority'
import {
  importProfileStateJson,
  readAcceptedProfileStateParsedSnapshot,
  readProfileStateParsedSnapshot,
  readProfileStateSnapshot
} from './documents/profile-state-documents'
import { readProfileStateRevision } from './database/profile-state-revision'
import {
  openWritableProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from './database/profile-state-database'
import {
  writeProfileStateDomains,
  type ProfileStateDomainTransaction
} from './documents/profile-state-domain-writes'
import {
  prepareProfileStateDomainMutation,
  validateProfileStateDomainTransaction
} from './documents/profile-state-domain-write-validation'
import { ProfileStateRevisionConflictError } from './documents/profile-state-document-validation'
import { assertProfileStateRevisionOnDisk } from './database/profile-state-revision-readmission'
import {
  quarantineProfileStateDatabase,
  type ProfileStateDatabaseQuarantine
} from './recovery/profile-state-database-quarantine'
import { writeProfileStateAuthorityJsonExport } from './legacy-json/profile-state-authority-exports'
import {
  buildCompleteDocumentReplacements,
  changedSessionPatches,
  spliceProfileStateFragments,
  splitProfileStatePayload
} from './documents/profile-state-complete-replacements'
import { ProfileStateBackupRotation } from './backup/profile-state-backup-rotation'
import { ensureProfileStateAuthorityMarker } from './database/profile-state-authority-marker'
import type {
  AutomationRunPersistedBase,
  ProfileStateWriterInitialization
} from './writer/profile-state-writer-protocol'
import { ProfileStateLegacyDocumentRefresh } from './document-parts/profile-state-legacy-document-refresh'

/** Reuse one writable handle; fenced domain commits preserve unchanged normalized rows. */
export class ProfileStateSqliteAuthority implements ProfileStateAuthority {
  private retired = false
  private observedRevision: number | undefined
  private writableDatabase: ReturnType<typeof openWritableProfileStateDatabase> | undefined
  private backupRotation: ProfileStateBackupRotation | undefined
  private readonly legacyDocuments = new ProfileStateLegacyDocumentRefresh()

  constructor(
    private readonly databasePath: string,
    private readonly profileId: string
  ) {}

  retireForWorker(): ProfileStateWriterInitialization {
    this.assertActive()
    const revision = this.observedRevision
    if (revision === undefined || this.backupRotation !== undefined) {
      throw new Error('Profile state worker handoff requires an admitted bootstrap authority')
    }
    const { databasePath, profileId } = this
    this.close()
    this.retired = true
    return { databasePath, profileId, revision }
  }

  initializeFromRevision(revision: number): void {
    this.assertActive()
    if (this.observedRevision !== undefined || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error('Invalid profile state worker revision handoff')
    }
    assertProfileStateRevisionOnDisk(this.databasePath, this.profileId, revision)
    this.observedRevision = revision
    this.assertCurrentRevision()
    this.legacyDocuments.startWriterThread(this.writableDatabase?.db)
  }

  get revision(): number {
    this.assertActive()
    if (this.observedRevision === undefined) {
      throw new Error('Profile state authority has no admitted revision')
    }
    return this.observedRevision
  }

  /** Bind startup payload and write fence to the same accepted revision. */
  readAcceptedState(
    rawJson: string
  ): ProfileStateAuthorityInitialState<ProfileStateSqliteAuthority> | undefined {
    this.assertActive()
    const opened = openProfileStateDatabaseReadOnly(this.databasePath, this.profileId)
    try {
      const snapshot = readAcceptedProfileStateParsedSnapshot(opened.db, rawJson)
      return snapshot
        ? this.createInitialState(snapshot.revision, snapshot.state, snapshot.automationRunsBase)
        : undefined
    } finally {
      opened.db.close()
    }
  }

  readInitialState(): ProfileStateAuthorityInitialState<ProfileStateSqliteAuthority> {
    this.assertActive()
    if (!this.writableDatabase && !existsSync(this.databasePath)) {
      return this.createInitialState(0, undefined)
    }
    const snapshot = this.withReadableDatabase((db) => readProfileStateParsedSnapshot(db))
    return this.createInitialState(
      snapshot.revision,
      snapshot.revision === 0 ? undefined : snapshot.state,
      snapshot.revision === 0 ? undefined : snapshot.automationRunsBase
    )
  }

  readSerializedState(): string | undefined {
    this.assertActive()
    if (!this.writableDatabase && !existsSync(this.databasePath)) {
      // Fence absence at revision zero against a concurrent creator.
      this.observedRevision = 0
      return undefined
    }
    const snapshot = this.withReadableDatabase((db) => readProfileStateSnapshot(db))
    this.observedRevision = snapshot.revision
    return snapshot.revision === 0 ? undefined : snapshot.json
  }

  writeSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    changes: Partial<Parameters<typeof writeProfileStateDomains>[1]> = {}
  ): void {
    this.assertActive()
    if (this.observedRevision === undefined) {
      // Direct callers must establish a revision fence even without Store's initial read.
      this.readSerializedState()
    }
    const opened = this.openWritableDatabase()
    this.legacyDocuments.catchUp(this.writableDatabase?.db)
    this.observedRevision = writeProfileStateDomains(opened.db, {
      ...changes,
      expectedRevision: this.observedRevision ?? 0,
      replacements
    }).revision
    this.legacyDocuments.afterWrite(() => this.writableDatabase?.db)
  }

  assertCurrentRevision(): void {
    const actualRevision = readProfileStateRevision(this.openWritableDatabase().db)
    if (this.observedRevision === undefined || actualRevision !== this.observedRevision) {
      throw new ProfileStateRevisionConflictError(this.observedRevision ?? 0, actualRevision)
    }
  }

  writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly unknown[]
  ): void {
    this.writeSerializedDomains(replacements, { automationRunsAfter: runs })
  }

  writeSerializedState(payload: Buffer): void {
    this.assertActive()
    this.writeCompleteSerializedDomains(splitProfileStatePayload(payload))
  }

  writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    { patches = [], patching }: Pick<ProfileStateDomainTransaction, 'patches' | 'patching'> = {}
  ): void {
    this.assertActive()
    if (this.observedRevision === undefined) {
      this.readSerializedState()
    }
    if (!Array.isArray(replacements) || replacements.length > 0) {
      validateProfileStateDomainTransaction({
        expectedRevision: this.observedRevision ?? 0,
        replacements
      })
    }
    const changed = changedSessionPatches(patches)
    const opened = this.openWritableDatabase()
    this.legacyDocuments.catchUp(this.writableDatabase?.db)
    const currentRevision = readProfileStateRevision(opened.db)
    const complete = buildCompleteDocumentReplacements(opened.db, replacements, patches)
    if (patches.length > 0 && complete.length === 0 && changed.length === 0) {
      // Only unchanged session domains: nothing to write, but still fence the revision.
      return this.assertCurrentRevision()
    }
    // Patches need the stored copy, so they never take the empty-database import.
    if (patches.length === 0 && (currentRevision === 0 || complete.length === 0)) {
      // Validate fragments independently so splicing cannot conceal malformed JSON.
      for (const replacement of replacements) {
        prepareProfileStateDomainMutation(replacement)
      }
      const rawJson = spliceProfileStateFragments(replacements)
      this.observedRevision = importProfileStateJson(opened.db, rawJson, {
        expectedRevision: this.observedRevision
      })
      return
    }
    this.observedRevision = writeProfileStateDomains(opened.db, {
      expectedRevision: this.observedRevision ?? currentRevision,
      replacements: complete,
      patches: changed,
      patching
    }).revision
    this.legacyDocuments.afterWrite(() => this.writableDatabase?.db)
  }

  scheduleBackup(): void {
    this.assertActive()
    this.backupRotation ??= new ProfileStateBackupRotation(this.databasePath, this.profileId)
    this.backupRotation.schedule()
  }

  async drainBackups(): Promise<void> {
    this.assertActive()
    await this.backupRotation?.drain()
  }

  writeJsonExport(targetPath: string): number {
    return writeProfileStateAuthorityJsonExport(
      this.openWritableDatabase().db,
      targetPath,
      this.observedRevision
    )
  }

  quarantineDatabase(quarantineRoot?: string, reason?: string): ProfileStateDatabaseQuarantine {
    this.assertActive()
    this.backupRotation?.assertIdle()
    this.close()
    return quarantineProfileStateDatabase(this.databasePath, this.profileId, quarantineRoot, reason)
  }

  get openDatabase() {
    return this.writableDatabase?.db
  }

  /** Only a graceful shutdown refreshes legacy rows; quarantine and maintenance closes must not write. */
  close(options: { refreshLegacyDocuments?: boolean } = {}): void {
    this.assertActive()
    this.backupRotation?.stop()
    this.legacyDocuments.beforeClose(this.writableDatabase?.db, options.refreshLegacyDocuments)
    this.writableDatabase?.db.close()
    this.writableDatabase = undefined
  }

  async pauseForMaintenance(): Promise<ProfileStateMaintenance> {
    const revision = this.revision
    await this.drainBackups()
    this.close()
    let consumed = false
    return {
      resume: async () => {
        if (consumed) {
          throw new Error('Profile maintenance resume has already been consumed')
        }
        consumed = true
        assertProfileStateRevisionOnDisk(this.databasePath, this.profileId, revision)
        this.assertCurrentRevision()
        this.backupRotation = undefined
      }
    }
  }

  private createInitialState(
    revision: number,
    value: Record<string, unknown> | undefined,
    automationRunsBase?: AutomationRunPersistedBase
  ): ProfileStateAuthorityInitialState<ProfileStateSqliteAuthority> {
    let consumed = false
    let pendingValue = value
    this.observedRevision = revision
    return {
      authority: this,
      ...(automationRunsBase ? { automationRunsBase } : {}),
      takeParsedState: () => {
        this.assertActive()
        if (consumed) {
          throw new Error('Profile state startup snapshot has already been consumed')
        }
        consumed = true
        const nextValue = pendingValue
        pendingValue = undefined
        this.observedRevision = revision
        return nextValue
      }
    }
  }

  private withReadableDatabase<T>(
    read: (db: NonNullable<ProfileStateSqliteAuthority['openDatabase']>) => T
  ): T {
    const opened =
      this.writableDatabase ?? openProfileStateDatabaseReadOnly(this.databasePath, this.profileId)
    try {
      return read(opened.db)
    } finally {
      if (opened !== this.writableDatabase) {
        opened.db.close()
      }
    }
  }

  private assertActive(): void {
    if (this.retired) {
      throw new Error('Profile state authority was retired for worker ownership')
    }
  }

  private openWritableDatabase(): NonNullable<ProfileStateSqliteAuthority['writableDatabase']> {
    this.assertActive()
    if (!this.writableDatabase) {
      const opened = openWritableProfileStateDatabase(this.databasePath, this.profileId)
      try {
        ensureProfileStateAuthorityMarker(this.databasePath)
        this.writableDatabase = opened
      } catch (error) {
        opened.db.close()
        throw error
      }
    }
    return this.writableDatabase
  }
}
