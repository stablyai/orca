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
import { ProfileStateDatabaseOpenError } from './database/profile-state-database-errors'
import {
  writeProfileStateDomains,
  type ProfileStateDomainTransaction
} from './documents/profile-state-domain-writes'
import { ProfileStateRevisionConflictError } from './documents/profile-state-document-validation'
import { assertProfileStateRevisionOnDisk } from './database/profile-state-revision-readmission'
import {
  quarantineProfileStateDatabase,
  type ProfileStateDatabaseQuarantine
} from './recovery/profile-state-database-quarantine'
import { writeProfileStateAuthorityJsonExport } from './legacy-json/profile-state-authority-exports'
import {
  planCompleteDomainWrite,
  spliceProfileStateFragments,
  splitProfileStatePayload
} from './documents/profile-state-complete-replacements'
import { readBotSpecialtyInWorker } from './backup/profile-state-backup-worker'
import { ProfileStateBackupRotation } from './backup/profile-state-backup-rotation'
import { ensureProfileStateAuthorityMarker } from './database/profile-state-authority-marker'
import type { ProfileStateWriterInitialization } from './writer/profile-state-writer-protocol'
import { isSqliteReadOnly } from '../../sqlite/sqlite-read-failure'

/** Reuse one writable handle; fenced domain commits preserve unchanged normalized rows. */
export class ProfileStateSqliteAuthority implements ProfileStateAuthority {
  private retired = false
  private observedRevision: number | undefined
  private writableDatabase: ReturnType<typeof openWritableProfileStateDatabase> | undefined
  private completedWritableOpen = false
  private backupRotation: ProfileStateBackupRotation | undefined
  private backupsStopped = false

  constructor(
    private readonly databasePath: string,
    private readonly profileId: string,
    private readonly options: {
      verifyBootstrapReadIntegrity?: boolean
      disableBackups?: boolean
    } = {}
  ) {}

  async readCommittedBotSpecialty(botId: string, hostId: string, createdAt: number) {
    this.assertActive()
    const { databasePath, profileId } = this
    return readBotSpecialtyInWorker({ databasePath, profileId, botId, hostId, createdAt })
  }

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
    const opened = this.openReadOnly(this.options.verifyBootstrapReadIntegrity)
    try {
      const snapshot = readAcceptedProfileStateParsedSnapshot(opened.db, rawJson)
      if (snapshot === undefined) {
        if (this.options.verifyBootstrapReadIntegrity === false) {
          this.openReadOnly(true).db.close()
        }
        return undefined
      }
      return this.createInitialState(snapshot.revision, snapshot.state)
    } finally {
      opened.db.close()
    }
  }

  readInitialState(): ProfileStateAuthorityInitialState<ProfileStateSqliteAuthority> {
    this.assertActive()
    if (!this.writableDatabase && !existsSync(this.databasePath)) {
      return this.createInitialState(0, undefined)
    }
    const opened =
      this.writableDatabase ?? this.openReadOnly(this.options.verifyBootstrapReadIntegrity)
    try {
      const { revision, state } = readProfileStateParsedSnapshot(opened.db)
      return this.createInitialState(revision, revision === 0 ? undefined : state)
    } finally {
      if (opened !== this.writableDatabase) {
        opened.db.close()
      }
    }
  }

  readSerializedState(): string | undefined {
    this.assertActive()
    if (!this.writableDatabase && !existsSync(this.databasePath)) {
      // Fence absence at revision zero against a concurrent creator.
      this.observedRevision = 0
      return undefined
    }
    const opened = this.writableDatabase ?? this.openReadOnly()
    try {
      const snapshot = readProfileStateSnapshot(opened.db)
      this.observedRevision = snapshot.revision
      return snapshot.revision === 0 ? undefined : snapshot.json
    } finally {
      if (opened !== this.writableDatabase) {
        opened.db.close()
      }
    }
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
    this.withWritableRetry((opened) => {
      this.observedRevision = writeProfileStateDomains(opened.db, {
        ...changes,
        expectedRevision: this.observedRevision ?? 0,
        replacements
      }).revision
    })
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
    {
      patches = [],
      patching,
      automationRunsPatch
    }: Pick<ProfileStateDomainTransaction, 'patches' | 'patching' | 'automationRunsPatch'> = {}
  ): void {
    this.assertActive()
    if (this.observedRevision === undefined) {
      this.readSerializedState()
    }
    this.withWritableRetry((opened) => {
      const currentRevision = readProfileStateRevision(opened.db)
      const plan = planCompleteDomainWrite(
        opened.db,
        this.observedRevision,
        currentRevision,
        replacements,
        patches,
        automationRunsPatch
      )
      if (plan.noop) {
        this.assertCurrentRevision()
        return
      }
      // Patches need the stored copy, so they never take the empty-database import.
      this.observedRevision = plan.useEmptyImport
        ? importProfileStateJson(opened.db, spliceProfileStateFragments(replacements), {
            expectedRevision: this.observedRevision
          })
        : writeProfileStateDomains(opened.db, {
            expectedRevision: this.observedRevision ?? currentRevision,
            replacements: plan.complete,
            patches: plan.changedPatches,
            patching,
            ...(plan.appliedRunsPatch ? { automationRunsPatch: plan.appliedRunsPatch } : {})
          }).revision
    })
  }

  scheduleBackup(): void {
    this.assertActive()
    if (this.options.disableBackups || this.backupsStopped) {
      return
    }
    this.backupRotation ??= new ProfileStateBackupRotation(this.databasePath, this.profileId)
    this.backupRotation.schedule()
  }

  async drainBackups(cancel = false): Promise<void> {
    this.assertActive()
    if (cancel) {
      this.backupsStopped = true
      this.backupRotation?.stop()
    }
    await this.backupRotation?.drain()
  }

  writeJsonExport(targetPath: string): number {
    const db = this.openWritableDatabase().db
    return writeProfileStateAuthorityJsonExport(db, targetPath, this.observedRevision)
  }

  quarantineDatabase(quarantineRoot?: string, reason?: string): ProfileStateDatabaseQuarantine {
    this.assertActive()
    this.backupRotation?.assertIdle()
    this.close()
    return quarantineProfileStateDatabase(this.databasePath, this.profileId, quarantineRoot, reason)
  }

  get openDatabase() {
    return this.writableDatabase?.readOnly ? undefined : this.writableDatabase?.db
  }

  close(): void {
    this.assertActive()
    this.backupRotation?.stop()
    this.writableDatabase?.db.close()
    this.writableDatabase = undefined
    this.completedWritableOpen = false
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
        this.backupsStopped = false
      }
    }
  }

  private createInitialState(
    revision: number,
    value: Record<string, unknown> | undefined
  ): ProfileStateAuthorityInitialState<ProfileStateSqliteAuthority> {
    let pending: { revision: number; value: Record<string, unknown> | undefined } | undefined = {
      revision,
      value
    }
    this.observedRevision = revision
    return {
      authority: this,
      takeParsedState: () => {
        this.assertActive()
        const snapshot = pending
        if (snapshot === undefined) {
          throw new Error('Profile state startup snapshot has already been consumed')
        }
        pending = undefined
        this.observedRevision = snapshot.revision
        return snapshot.value
      }
    }
  }

  private assertActive(): void {
    if (this.retired) {
      throw new Error('Profile state authority was retired for worker ownership')
    }
  }

  private openReadOnly(verifyIntegrity = true) {
    return openProfileStateDatabaseReadOnly(this.databasePath, this.profileId, { verifyIntegrity })
  }

  private withWritableRetry<T>(
    write: (opened: NonNullable<ProfileStateSqliteAuthority['writableDatabase']>) => T
  ): T {
    try {
      return write(this.openWritableDatabase())
    } catch (error) {
      if (!isSqliteReadOnly(error) || !this.writableDatabase) {
        throw error
      }
      const stale = this.writableDatabase
      this.writableDatabase = undefined
      stale.db.close()
      let reopened: NonNullable<ProfileStateSqliteAuthority['writableDatabase']>
      try {
        reopened = this.openWritableDatabase(true)
      } catch (reopenError) {
        if (
          reopenError instanceof ProfileStateDatabaseOpenError &&
          isSqliteReadOnly(reopenError.cause)
        ) {
          throw reopenError.cause
        }
        throw reopenError
      }
      return write(reopened)
    }
  }

  private openWritableDatabase(
    retrying = false
  ): NonNullable<ProfileStateSqliteAuthority['writableDatabase']> {
    this.assertActive()
    if (!this.writableDatabase) {
      const probeWrite = retrying || this.completedWritableOpen
      try {
        const opened = openWritableProfileStateDatabase(
          this.databasePath,
          this.profileId,
          probeWrite ? { probeWrite: true } : undefined
        )
        try {
          ensureProfileStateAuthorityMarker(this.databasePath)
          this.writableDatabase = opened
          this.completedWritableOpen = true
        } catch (error) {
          opened.db.close()
          throw error
        }
      } catch (error) {
        if (
          !retrying &&
          probeWrite &&
          error instanceof ProfileStateDatabaseOpenError &&
          isSqliteReadOnly(error.cause)
        ) {
          this.writableDatabase = this.openReadOnly(false)
          return this.writableDatabase
        }
        throw error
      }
    }
    return this.writableDatabase
  }
}
