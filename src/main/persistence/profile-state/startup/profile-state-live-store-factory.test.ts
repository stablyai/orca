import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  openProfileStateDatabase,
  openProfileStateDatabaseReadOnly
} from '../database/profile-state-database'
import { PROFILE_STATE_DOCUMENT_PARTS_TABLE } from '../database/profile-state-database-schema'
import { ProfileStateDatabaseOpenError } from '../database/profile-state-database-errors'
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

function corruptUnusedTableFixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-live-corrupt-'))
  roots.push(root)
  const databaseFile = join(root, 'profile-state.db')
  const dataFile = join(root, 'orca-data.json')
  const profileId = 'live-corrupt-test'
  const opened = openProfileStateDatabase(databaseFile, profileId)
  let pageSize: number
  let unusedRootPage: number
  try {
    importProfileStateJson(opened.db, JSON.stringify({ settings: { theme: 'dark' } }))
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
  const bytes = readFileSync(databaseFile)
  bytes[(unusedRootPage - 1) * pageSize] = 0xff
  writeFileSync(databaseFile, bytes)
  return { dataFile, databaseFile, profileId }
}

describe('live profile state store deferred integrity verification', () => {
  it('wraps worker quick_check corruption in ProfileStateRecoveryRequiredError', async () => {
    const { dataFile, databaseFile, profileId } = corruptUnusedTableFixture()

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
  })
})
