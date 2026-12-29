import { build } from 'esbuild'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { isSqliteReadOnly, sqliteErrcode } from '../../../sqlite/sqlite-read-failure'
import { hasProfileStateAuthorityMarker } from '../database/profile-state-authority-marker'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import {
  PROFILE_STATE_AUTOMATION_RUNS_ORDINAL_INDEX,
  PROFILE_STATE_DATABASE_SCHEMA_VERSION,
  PROFILE_STATE_DOCUMENT_PARTS_TABLE
} from '../database/profile-state-database-schema'
import { ProfileStateDatabaseOpenError } from '../database/profile-state-database-errors'
import {
  hashProfileStatePayload,
  ProfileStateDocumentCorruptionError
} from '../documents/profile-state-document-validation'
import { importProfileStateJson } from '../documents/profile-state-documents'
import { ProfileStateRecoveryRequiredError } from '../recovery/profile-state-recovery-required'
import { createLiveProfileStateStore } from './profile-state-live-store-factory'
import {
  formatProfileStateStartupFailure,
  profileStateStartupFailureClass
} from './profile-state-startup-failure'

let bundleRoot: string
let workerPath: string
const roots: string[] = []

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-live-store-bundle-'))
  workerPath = join(bundleRoot, 'profile-state-writer-worker-entry.js')
  await build({
    entryPoints: [
      resolve('src/main/persistence/profile-state/writer/profile-state-writer-worker-entry.ts')
    ],
    outfile: workerPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

function profileFixture(
  options: {
    corruptUnusedTable?: boolean
    divergedJson?: boolean
    dropAdditiveIndex?: boolean
    schemaVersion?: number
  } = {}
) {
  const root = mkdtempSync(join(tmpdir(), 'orca-live-corrupt-'))
  roots.push(root)
  const databaseFile = join(root, 'profile-state.db')
  const dataFile = join(root, 'orca-data.json')
  const profileId = 'live-corrupt-test'
  const opened = openProfileStateDatabase(databaseFile, profileId)
  let pageSize: number
  let unusedRootPage: number
  try {
    const initialJson = JSON.stringify({ settings: { theme: 'dark' } })
    importProfileStateJson(
      opened.db,
      initialJson,
      options.divergedJson
        ? { acceptedLegacyJsonHash: hashProfileStatePayload(initialJson) }
        : undefined
    )
    if (options.schemaVersion !== undefined) {
      opened.db.pragma(`user_version = ${options.schemaVersion}`)
    }
    if (options.dropAdditiveIndex) {
      opened.db.exec(`DROP INDEX IF EXISTS ${PROFILE_STATE_AUTOMATION_RUNS_ORDINAL_INDEX}`)
    }
    opened.db.pragma('wal_checkpoint(TRUNCATE)')
    pageSize = Number(opened.db.pragma('page_size', { simple: true }))
    const row = opened.db
      .prepare('SELECT rootpage FROM sqlite_master WHERE name = ?')
      .get(PROFILE_STATE_DOCUMENT_PARTS_TABLE)
    if (
      typeof row !== 'object' ||
      row === null ||
      !('rootpage' in row) ||
      typeof row.rootpage !== 'number'
    ) {
      throw new Error('Expected rootpage for unused profile_state_document_parts table')
    }
    unusedRootPage = row.rootpage
  } finally {
    opened.db.close()
  }
  if (options.divergedJson) {
    writeFileSync(dataFile, JSON.stringify({ settings: { theme: 'older-build-edit' } }))
  }
  if (options.corruptUnusedTable) {
    const bytes = readFileSync(databaseFile)
    bytes[(unusedRootPage - 1) * pageSize] = 0xff
    writeFileSync(databaseFile, bytes)
  }
  return { root, dataFile, databaseFile, profileId }
}

describe('live profile state store deferred integrity verification', () => {
  it('rejects a competing commit between writer initialization and the ready reply', async () => {
    const { root, dataFile, databaseFile, profileId } = profileFixture()
    const competingWorker = join(root, 'competing-worker.cjs')
    await build({
      stdin: {
        resolveDir: resolve('src/main/persistence/profile-state'),
        contents: `
          const { ProfileStateSqliteAuthority } = require('./profile-state-sqlite-authority')
          const { databasePath, profileId } = require('node:worker_threads').workerData
          const initialize = ProfileStateSqliteAuthority.prototype.initializeFromRevision
          ProfileStateSqliteAuthority.prototype.initializeFromRevision = function (revision) {
            initialize.call(this, revision)
            const other = new ProfileStateSqliteAuthority(databasePath, profileId)
            try {
              other.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
            } finally {
              other.close()
            }
          }
          require('./writer/profile-state-writer-worker-entry')
        `
      },
      outfile: competingWorker,
      bundle: true,
      platform: 'node',
      format: 'cjs'
    })

    await expect(
      createLiveProfileStateStore(
        { dataFile, databaseFile, profileId },
        { workerPath: competingWorker }
      )
    ).rejects.toMatchObject({ code: 'profile-state-revision-conflict' })
  })

  it('wraps worker quick_check corruption in ProfileStateRecoveryRequiredError without writing .authority', async () => {
    const { dataFile, databaseFile, profileId } = profileFixture({ corruptUnusedTable: true })

    const unchecked = openProfileStateDatabaseReadOnly(databaseFile, profileId, {
      verifyIntegrity: false
    })
    unchecked.db.close()

    expect(() => openProfileStateDatabaseReadOnly(databaseFile, profileId)).toThrow(
      ProfileStateDatabaseOpenError
    )

    const error = await createLiveProfileStateStore(
      { dataFile, databaseFile, profileId },
      { workerPath }
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ProfileStateRecoveryRequiredError)
    if (!(error instanceof ProfileStateRecoveryRequiredError)) {
      throw new Error('Expected ProfileStateRecoveryRequiredError')
    }
    expect(error.databaseFile).toBe(databaseFile)
    expect(error.profileId).toBe(profileId)
    expect(error.cause).toBeInstanceOf(ProfileStateDatabaseOpenError)
    if (!(error.cause instanceof ProfileStateDatabaseOpenError)) {
      throw new Error('Expected ProfileStateDatabaseOpenError cause from writer worker')
    }
    expect(error.cause.code).toBe('unreadable')
    expect(profileStateStartupFailureClass(error)).toBe('recovery-required')
    expect(formatProfileStateStartupFailure(error)).toContain(
      'Orca cannot safely open the active profile because its SQLite state is unreadable.'
    )
    expect(hasProfileStateAuthorityMarker(databaseFile)).toBe(false)
  })

  it('requires recovery instead of copy-choice or newer-schema when corruption accompanies diverged JSON or future schema', async () => {
    const diverged = profileFixture({ corruptUnusedTable: true, divergedJson: true })
    const divergedError = await createLiveProfileStateStore(
      {
        dataFile: diverged.dataFile,
        databaseFile: diverged.databaseFile,
        profileId: diverged.profileId
      },
      { workerPath }
    ).catch((caught: unknown) => caught)
    expect(divergedError).toBeInstanceOf(ProfileStateRecoveryRequiredError)
    expect(profileStateStartupFailureClass(divergedError)).toBe('recovery-required')

    const future = profileFixture({
      corruptUnusedTable: true,
      schemaVersion: PROFILE_STATE_DATABASE_SCHEMA_VERSION + 1
    })
    const futureError = await createLiveProfileStateStore(
      {
        dataFile: future.dataFile,
        databaseFile: future.databaseFile,
        profileId: future.profileId
      },
      { workerPath }
    ).catch((caught: unknown) => caught)
    expect(futureError).toBeInstanceOf(ProfileStateRecoveryRequiredError)
    expect(profileStateStartupFailureClass(futureError)).toBe('recovery-required')
    expect(futureError).not.toBeInstanceOf(ProfileStateDocumentCorruptionError)
  })

  it('does not ask for recovery when startup fails with SQLite read-only', async (context) => {
    if (process.platform === 'win32') {
      context.skip()
    }
    const readOnlyDir = profileFixture()
    const probeFile = join(readOnlyDir.root, '.write-probe')
    chmodSync(readOnlyDir.root, 0o555)
    let blocksDirWrites = false
    try {
      writeFileSync(probeFile, '')
      rmSync(probeFile, { force: true })
    } catch {
      blocksDirWrites = true
    }
    if (!blocksDirWrites) {
      chmodSync(readOnlyDir.root, 0o700)
      context.skip()
    }

    try {
      const dirError = await createLiveProfileStateStore(
        {
          dataFile: readOnlyDir.dataFile,
          databaseFile: readOnlyDir.databaseFile,
          profileId: readOnlyDir.profileId
        },
        { workerPath }
      ).catch((caught: unknown) => caught)

      expect(dirError).toBeInstanceOf(ProfileStateDatabaseOpenError)
      expect(dirError).not.toBeInstanceOf(ProfileStateRecoveryRequiredError)
      if (dirError instanceof ProfileStateDatabaseOpenError) {
        expect(sqliteErrcode(dirError.cause)).toBe(1544)
        expect(isSqliteReadOnly(dirError.cause)).toBe(true)
      }
      expect(profileStateStartupFailureClass(dirError)).toBeUndefined()
      expect(formatProfileStateStartupFailure(dirError)).toBeUndefined()

      chmodSync(readOnlyDir.root, 0o700)
      const dirRecovered = await createLiveProfileStateStore(
        {
          dataFile: readOnlyDir.dataFile,
          databaseFile: readOnlyDir.databaseFile,
          profileId: readOnlyDir.profileId
        },
        { workerPath }
      )
      await dirRecovered.store.freezeWritesAsync()
    } finally {
      chmodSync(readOnlyDir.root, 0o700)
    }

    const { dataFile, databaseFile, profileId } = profileFixture({ dropAdditiveIndex: true })
    chmodSync(databaseFile, 0o444)
    let blocksFileWrites = false
    const probe = new Database(databaseFile)
    try {
      probe.exec('UPDATE profile_state_meta SET value = value WHERE 0')
    } catch {
      blocksFileWrites = true
    } finally {
      probe.close()
    }
    if (!blocksFileWrites) {
      chmodSync(databaseFile, 0o644)
      context.skip()
    }

    const restoreWritable = (): void => {
      for (const path of [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`]) {
        if (existsSync(path)) {
          chmodSync(path, 0o644)
        }
      }
    }
    try {
      const readOnlyError = await createLiveProfileStateStore(
        { dataFile, databaseFile, profileId },
        { workerPath }
      ).catch((caught: unknown) => caught)

      expect(readOnlyError).toBeInstanceOf(ProfileStateDatabaseOpenError)
      expect(readOnlyError).not.toBeInstanceOf(ProfileStateRecoveryRequiredError)
      if (readOnlyError instanceof ProfileStateDatabaseOpenError) {
        expect(isSqliteReadOnly(readOnlyError.cause)).toBe(true)
      }
      expect(profileStateStartupFailureClass(readOnlyError)).toBeUndefined()
      expect(formatProfileStateStartupFailure(readOnlyError)).toBeUndefined()

      restoreWritable()
      const recovered = await createLiveProfileStateStore(
        { dataFile, databaseFile, profileId },
        { workerPath }
      )
      await recovered.store.freezeWritesAsync()
    } finally {
      restoreWritable()
    }
  })
})
