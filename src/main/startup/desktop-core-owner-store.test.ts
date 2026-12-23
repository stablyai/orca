import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDesktopCoreOwner,
  isDesktopCoreOwnerBackend
} from '../../shared/backend/desktop-core-owner-switch'
import {
  clearDesktopCoreOwnerPendingBootOnCleanQuit,
  DESKTOP_CORE_OWNER_FILE,
  disableDesktopCoreOwnerAfterBackendUnavailable,
  getDesktopCoreOwnerStatus,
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

  it('enforces precedence: serve mode > env override > persisted file without mutating disk or process.env', () => {
    const previousEnv = process.env.ORCA_DESKTOP_CORE_OWNER
    try {
      delete process.env.ORCA_DESKTOP_CORE_OWNER

      const serveDir = makeUserDataDir()
      const enabledJson = JSON.stringify({ version: 1, enabled: true })
      writeFileSync(recordPath(serveDir), enabledJson)
      const serveStatus = initializeDesktopCoreOwnerForStartup({
        userDataPath: serveDir,
        appVersion: '1.0.0',
        isServeMode: true,
        env: { ORCA_DESKTOP_CORE_OWNER: 'backend' }
      })
      expect(serveStatus.appliedOwner).toBe('main')
      expect(getDesktopCoreOwner()).toBe('main')
      expect(readFileSync(recordPath(serveDir), 'utf-8')).toBe(enabledJson)

      resetDesktopCoreOwnerStoreForTests()
      const envMainDir = makeUserDataDir()
      writeFileSync(recordPath(envMainDir), enabledJson)
      const envMainStatus = initializeDesktopCoreOwnerForStartup({
        userDataPath: envMainDir,
        appVersion: '1.0.0',
        isServeMode: false,
        env: { ORCA_DESKTOP_CORE_OWNER: 'main' }
      })
      expect(envMainStatus).toEqual({
        appliedOwner: 'main',
        configuredEnabled: true,
        envOverride: 'main',
        disabledAfterFailure: null,
        restartRequired: false
      })
      expect(getDesktopCoreOwner()).toBe('main')
      expect(setDesktopCoreOwnerEnabled(false)).toEqual(envMainStatus)
      expect(readFileSync(recordPath(envMainDir), 'utf-8')).toBe(enabledJson)

      resetDesktopCoreOwnerStoreForTests()
      const envBackendDir = makeUserDataDir()
      const disabledJson = JSON.stringify({ version: 1, enabled: false })
      writeFileSync(recordPath(envBackendDir), disabledJson)
      const envBackendStatus = initializeDesktopCoreOwnerForStartup({
        userDataPath: envBackendDir,
        appVersion: '1.0.0',
        isServeMode: false,
        env: { ORCA_DESKTOP_CORE_OWNER: 'backend' }
      })
      expect(envBackendStatus).toEqual({
        appliedOwner: 'backend',
        configuredEnabled: false,
        envOverride: 'backend',
        disabledAfterFailure: null,
        restartRequired: false
      })
      expect(isDesktopCoreOwnerBackend()).toBe(true)
      expect(setDesktopCoreOwnerEnabled(true)).toEqual(envBackendStatus)
      expect(readFileSync(recordPath(envBackendDir), 'utf-8')).toBe(disabledJson)
      expect(process.env.ORCA_DESKTOP_CORE_OWNER).toBeUndefined()
    } finally {
      if (previousEnv === undefined) {
        delete process.env.ORCA_DESKTOP_CORE_OWNER
      } else {
        process.env.ORCA_DESKTOP_CORE_OWNER = previousEnv
      }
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

  it('auto-disables when backend becomes unavailable in setting-driven mode and ignores env-overridden launches', () => {
    const dir = makeUserDataDir()
    writeFileSync(recordPath(dir), JSON.stringify({ version: 1, enabled: true }))

    initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '3.0.0',
      isServeMode: false,
      env: {},
      now: () => 5_000
    })
    expect(disableDesktopCoreOwnerAfterBackendUnavailable(() => 6_000)).toBe(true)
    expect(getDesktopCoreOwnerStatus()).toEqual({
      appliedOwner: 'backend',
      configuredEnabled: false,
      envOverride: null,
      disabledAfterFailure: {
        appVersion: '3.0.0',
        reason: 'backend_unavailable',
        at: 6_000
      },
      restartRequired: true
    })
    expect(readRawRecord(dir)).toEqual({
      version: 1,
      enabled: false,
      disabledAfterFailure: {
        appVersion: '3.0.0',
        reason: 'backend_unavailable',
        at: 6_000
      }
    })

    // Next launch boots main with the failure metadata preserved.
    resetDesktopCoreOwnerStoreForTests()
    const nextBoot = initializeDesktopCoreOwnerForStartup({
      userDataPath: dir,
      appVersion: '3.0.0',
      isServeMode: false,
      env: {}
    })
    expect(nextBoot.appliedOwner).toBe('main')
    expect(nextBoot.disabledAfterFailure).toEqual({
      appVersion: '3.0.0',
      reason: 'backend_unavailable',
      at: 6_000
    })

    // Env-overridden backend launch must not touch disk on backend unavailable.
    resetDesktopCoreOwnerStoreForTests()
    const envDir = makeUserDataDir()
    initializeDesktopCoreOwnerForStartup({
      userDataPath: envDir,
      appVersion: '3.0.0',
      isServeMode: false,
      env: { ORCA_DESKTOP_CORE_OWNER: 'backend' }
    })
    expect(disableDesktopCoreOwnerAfterBackendUnavailable(() => 7_000)).toBe(false)
    expect(existsSync(recordPath(envDir))).toBe(false)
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

  it('retries pendingBoot clear and backend-unavailable fallback after transient write failures', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const withUnwritableDir = (dir: string, run: () => void): void => {
      const parkedDir = `${dir}.parked`
      renameSync(dir, parkedDir)
      try {
        run()
      } finally {
        if (existsSync(parkedDir) && !existsSync(dir)) {
          renameSync(parkedDir, dir)
        }
      }
    }
    try {
      const dir = makeUserDataDir()
      writeFileSync(recordPath(dir), JSON.stringify({ version: 1, enabled: true }))
      initializeDesktopCoreOwnerForStartup({
        userDataPath: dir,
        appVersion: '5.0.0',
        isServeMode: false,
        env: {}
      })

      // Failed ready write keeps pendingBoot retryable on clean quit, unless backend is unavailable.
      withUnwritableDir(dir, () => markDesktopCoreOwnerBackendReady())
      expect(readRawRecord(dir)).toEqual({
        version: 1,
        enabled: true,
        pendingBoot: { appVersion: '5.0.0', attempts: 1 }
      })
      clearDesktopCoreOwnerPendingBootOnCleanQuit({ backendUnavailable: true })
      expect(readRawRecord(dir)).toEqual({
        version: 1,
        enabled: true,
        pendingBoot: { appVersion: '5.0.0', attempts: 1 }
      })
      clearDesktopCoreOwnerPendingBootOnCleanQuit()
      expect(readRawRecord(dir)).toEqual({ version: 1, enabled: true })

      // Failed backend-unavailable fallback stays retryable and persists on clean quit even when unavailable.
      withUnwritableDir(dir, () => {
        expect(disableDesktopCoreOwnerAfterBackendUnavailable(() => 9_000)).toBe(false)
      })
      expect(getDesktopCoreOwnerStatus()).toEqual({
        appliedOwner: 'backend',
        configuredEnabled: true,
        envOverride: null,
        disabledAfterFailure: null,
        restartRequired: false
      })
      expect(readRawRecord(dir)).toEqual({ version: 1, enabled: true })

      clearDesktopCoreOwnerPendingBootOnCleanQuit({ backendUnavailable: true })
      expect(readRawRecord(dir)).toEqual({
        version: 1,
        enabled: false,
        disabledAfterFailure: {
          appVersion: '5.0.0',
          reason: 'backend_unavailable',
          at: 9_000
        }
      })
      expect(getDesktopCoreOwnerStatus().configuredEnabled).toBe(false)
      expect(disableDesktopCoreOwnerAfterBackendUnavailable(() => 10_000)).toBe(false)

      // Failed backend-unavailable fallback is also directly retryable on a later call.
      resetDesktopCoreOwnerStoreForTests()
      const retryDir = makeUserDataDir()
      writeFileSync(recordPath(retryDir), JSON.stringify({ version: 1, enabled: true }))
      initializeDesktopCoreOwnerForStartup({
        userDataPath: retryDir,
        appVersion: '5.0.0',
        isServeMode: false,
        env: {}
      })
      withUnwritableDir(retryDir, () => {
        expect(disableDesktopCoreOwnerAfterBackendUnavailable(() => 11_000)).toBe(false)
      })
      expect(disableDesktopCoreOwnerAfterBackendUnavailable(() => 12_000)).toBe(true)
      expect(readRawRecord(retryDir)).toEqual({
        version: 1,
        enabled: false,
        disabledAfterFailure: {
          appVersion: '5.0.0',
          reason: 'backend_unavailable',
          at: 11_000
        }
      })
    } finally {
      warnSpy.mockRestore()
    }
  })
})
