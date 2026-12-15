import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  browserIdentityModeRecordPath,
  readBrowserIdentityModeRecord
} from './browser-identity-mode-record'
import {
  initializeBrowserIdentityModeStore,
  setBrowserIdentityMode
} from './browser-identity-mode-store'

describe('readBrowserIdentityModeRecord', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  function createTempUserData(): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-browser-identity-record-'))
    tempDirs.push(dir)
    return dir
  }

  it('loads legacy records that still contain migrationNoticePending', () => {
    const explicitCleanDir = createTempUserData()
    writeFileSync(
      browserIdentityModeRecordPath(explicitCleanDir),
      JSON.stringify({
        version: 1,
        mode: 'clean',
        explicitSelection: true,
        migrationNoticePending: false
      }),
      'utf-8'
    )

    expect(readBrowserIdentityModeRecord(explicitCleanDir)).toEqual({
      state: 'valid',
      appliedMode: 'clean',
      configuredMode: 'clean',
      explicitSelection: true
    })

    const implicitPendingDir = createTempUserData()
    writeFileSync(
      browserIdentityModeRecordPath(implicitPendingDir),
      JSON.stringify({
        version: 1,
        mode: 'clean',
        explicitSelection: false,
        migrationNoticePending: true
      }),
      'utf-8'
    )

    expect(readBrowserIdentityModeRecord(implicitPendingDir)).toEqual({
      state: 'valid',
      appliedMode: 'native',
      configuredMode: 'native',
      explicitSelection: false
    })
  })

  it('loads current records without legacy notice fields and still classifies future/corrupt data', () => {
    const currentDir = createTempUserData()
    writeFileSync(
      browserIdentityModeRecordPath(currentDir),
      JSON.stringify({ version: 1, mode: 'clean', explicitSelection: true }),
      'utf-8'
    )
    expect(readBrowserIdentityModeRecord(currentDir)).toEqual({
      state: 'valid',
      appliedMode: 'clean',
      configuredMode: 'clean',
      explicitSelection: true
    })

    const futureDir = createTempUserData()
    writeFileSync(
      browserIdentityModeRecordPath(futureDir),
      JSON.stringify({ version: 2, mode: 'clean', explicitSelection: true }),
      'utf-8'
    )
    expect(readBrowserIdentityModeRecord(futureDir).state).toBe('future')

    const corruptDir = createTempUserData()
    writeFileSync(
      browserIdentityModeRecordPath(corruptDir),
      JSON.stringify({ version: 1, mode: 'unknown', explicitSelection: true }),
      'utf-8'
    )
    expect(readBrowserIdentityModeRecord(corruptDir).state).toBe('corrupt')
  })

  it('writes records that still match the older build schema with migrationNoticePending: false', async () => {
    const dir = createTempUserData()
    initializeBrowserIdentityModeStore(dir)

    const result = await setBrowserIdentityMode('clean')
    expect(result.ok).toBe(true)

    const written = JSON.parse(readFileSync(browserIdentityModeRecordPath(dir), 'utf-8'))
    expect(written).toEqual({
      version: 1,
      mode: 'clean',
      explicitSelection: true,
      migrationNoticePending: false
    })
    expect(readBrowserIdentityModeRecord(dir)).toEqual({
      state: 'valid',
      appliedMode: 'clean',
      configuredMode: 'clean',
      explicitSelection: true
    })
  })
})
