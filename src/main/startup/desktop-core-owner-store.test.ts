import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDesktopCoreOwner,
  isDesktopCoreOwnerBackend
} from '../../shared/backend/desktop-core-owner-switch'
import {
  clearDesktopCoreOwnerPendingBootOnCleanQuit,
  DESKTOP_CORE_OWNER_FILE,
  initializeDesktopCoreOwnerForStartup,
  markDesktopCoreOwnerBackendReady,
  resetDesktopCoreOwnerStoreForTests,
  setDesktopCoreOwnerEnabled
} from './desktop-core-owner-store'

const tempDirs: string[] = []

function makeUserDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-desktop-core-owner-'))
  tempDirs.push(dir)
  return dir
}

function recordPath(userDataPath: string): string {
  return join(userDataPath, DESKTOP_CORE_OWNER_FILE)
}

function readRawRecord(userDataPath: string): unknown {
  return JSON.parse(readFileSync(recordPath(userDataPath), 'utf-8'))
}

afterEach(() => {
  resetDesktopCoreOwnerStoreForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('desktop-core-owner-store', () => {
  it('fails closed to main without creating a file when missing or corrupt', () => {
    const missingDir = makeUserDataDir()
    const missingStatus = initializeDesktopCoreOwnerForStartup({
      userDataPath: missingDir,
      appVersion: '1.0.0',
      isServeMode: false,
      env: {}
    })
    expect(missingStatus).toEqual({
      appliedOwner: 'main',
      configuredEnabled: false,
      envOverride: null,
      disabledAfterFailure: null,
      restartRequired: false
    })
    expect(getDesktopCoreOwner()).toBe('main')
    expect(isDesktopCoreOwnerBackend()).toBe(false)
    expect(existsSync(recordPath(missingDir))).toBe(false)

    for (const raw of [
      '{not-json',
      'null',
      JSON.stringify({ version: 2, enabled: true }),
      JSON.stringify({ version: 1, enabled: 'yes' }),
      JSON.stringify({
        version: 1,
        enabled: true,
        pendingBoot: { appVersion: '1.0.0', attempts: '2' }
      }),
      JSON.stringify({ version: 1, enabled: true, pendingBoot: null }),
      JSON.stringify({
        version: 1,
        enabled: true,
        disabledAfterFailure: { appVersion: '1.0.0', reason: 'unknown', at: 1 }
      }),
      JSON.stringify({ version: 1, enabled: false, disabledAfterFailure: 'bad' })
    ]) {
      resetDesktopCoreOwnerStoreForTests()
      const dir = makeUserDataDir()
      writeFileSync(recordPath(dir), raw)
      const status = initializeDesktopCoreOwnerForStartup({
        userDataPath: dir,
        appVersion: '1.0.0',
        isServeMode: false,
        env: {}
      })
      expect(status.appliedOwner).toBe('main')
      expect(status.configuredEnabled).toBe(false)
      expect(status.disabledAfterFailure).toBeNull()
      expect(readFileSync(recordPath(dir), 'utf-8')).toBe(raw)
    }
  })

  it('writes pendingBoot on enabled launch and clears it on backend ready or clean early quit', () => {
    const dir = makeUserDataDir()
    writeFileSync(recordPath(dir), JSON.stringify({ version: 1, enabled: true }))

    const status = initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '1.2.3',
      isServeMode: false,
      env: {}
    })
    expect(status.appliedOwner).toBe('backend')
    expect(isDesktopCoreOwnerBackend()).toBe(true)
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: true,
      pendingBoot: { appVersion: '1.2.3', attempts: 1 }
    })

    markDesktopCoreOwnerBackendReady()
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: true
    })

    // Next launch followed by intentional early quit before readiness clears pendingBoot.
    resetDesktopCoreOwnerStoreForTests()
    initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '1.2.3',
      isServeMode: false,
      env: {}
    })
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: true,
      pendingBoot: { appVersion: '1.2.3', attempts: 1 }
    })
    clearDesktopCoreOwnerPendingBootOnCleanQuit()
    expect(readRawRecord(dir)).toEqual({ version: 1, enabled: true })
  })

  it('auto-disables after 2 uncompleted backend launches on the same appVersion and resets on version change', () => {
    const dir = makeUserDataDir()
    writeFileSync(recordPath(dir), JSON.stringify({ version: 1, enabled: true }))

    // Attempt 1 crashes before ready.
    const boot1 = initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '2.0.0',
      isServeMode: false,
      env: {},
      now: () => 1_000
    })
    expect(boot1.appliedOwner).toBe('backend')
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: true,
      pendingBoot: { appVersion: '2.0.0', attempts: 1 }
    })

    // Attempt 2 crashes before ready.
    resetDesktopCoreOwnerStoreForTests()
    const boot2 = initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '2.0.0',
      isServeMode: false,
      env: {},
      now: () => 2_000
    })
    expect(boot2.appliedOwner).toBe('backend')
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: true,
      pendingBoot: { appVersion: '2.0.0', attempts: 2 }
    })

    // Attempt 3 sees attempts >= 2 for same version -> auto-disables and latches main.
    resetDesktopCoreOwnerStoreForTests()
    const boot3 = initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '2.0.0',
      isServeMode: false,
      env: {},
      now: () => 3_000
    })
    expect(boot3).toEqual({
      appliedOwner: 'main',
      configuredEnabled: false,
      envOverride: null,
      disabledAfterFailure: {
        appVersion: '2.0.0',
        reason: 'startup_crash_loop',
        at: 3_000
      },
      restartRequired: false
    })
    expect(getDesktopCoreOwner()).toBe('main')
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: false,
      disabledAfterFailure: {
        appVersion: '2.0.0',
        reason: 'startup_crash_loop',
        at: 3_000
      }
    })

    // Re-enabling clears disabledAfterFailure and marks restartRequired.
    const reenabled = setDesktopCoreOwnerEnabled(true)
    expect(reenabled).toEqual({
      appliedOwner: 'main',
      configuredEnabled: true,
      envOverride: null,
      disabledAfterFailure: null,
      restartRequired: true
    })
    expect(readRawRecord(dir)).toEqual({ version: 1, enabled: true })

    // A newer appVersion with stale pendingBoot attempts >= 2 gets a fresh attempt count.
    resetDesktopCoreOwnerStoreForTests()
    writeFileSync(
      recordPath(dir),
      JSON.stringify({
        version: 1,
        enabled: true,
        pendingBoot: { appVersion: '2.0.0', attempts: 2 }
      })
    )
    const upgradedBoot = initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '2.0.1',
      isServeMode: false,
      env: {}
    })
    expect(upgradedBoot.appliedOwner).toBe('backend')
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: true,
      pendingBoot: { appVersion: '2.0.1', attempts: 1 }
    })
  })

  it('does not let late backend ready overwrite a user toggle off', () => {
    const dir = makeUserDataDir()
    writeFileSync(recordPath(dir), JSON.stringify({ version: 1, enabled: true }))

    initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '4.0.0',
      isServeMode: false,
      env: {}
    })
    const toggledOff = setDesktopCoreOwnerEnabled(false)
    expect(toggledOff.configuredEnabled).toBe(false)
    expect(toggledOff.restartRequired).toBe(true)

    markDesktopCoreOwnerBackendReady()
    expect(readRawRecord(dir)).toEqual({ version: 1, enabled: false })
  })
})
