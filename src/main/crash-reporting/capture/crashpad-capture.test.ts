import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon.test-fixture'

const { crashReporterStart, appGetPath } = vi.hoisted(() => ({
  crashReporterStart: vi.fn(),
  appGetPath: vi.fn(() => '/tmp/orca-test-crash-dumps')
}))

vi.mock('electron', () => ({
  app: { getPath: appGetPath },
  crashReporter: { start: crashReporterStart }
}))

const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

async function loadModules() {
  vi.resetModules()
  const [addonModule, captureModule] = await Promise.all([
    import('../../../shared/secure-storage/windows-security-addon'),
    import('./crashpad-capture')
  ])
  return {
    setWindowsSecurityForTests: addonModule.setWindowsSecurityForTests,
    resetWindowsSecurityLoadForTests: addonModule.resetWindowsSecurityLoadForTests,
    startCrashpadCapture: captureModule.startCrashpadCapture
  }
}

describe('startCrashpadCapture Windows std-handle detachment', () => {
  afterEach(() => {
    setPlatform(originalPlatform)
    crashReporterStart.mockReset()
    appGetPath.mockReset()
    appGetPath.mockReturnValue('/tmp/orca-test-crash-dumps')
    vi.restoreAllMocks()
  })

  it('detaches and restores std handles around crashReporter.start on Windows', async () => {
    setPlatform('win32')
    const { setWindowsSecurityForTests, resetWindowsSecurityLoadForTests, startCrashpadCapture } =
      await loadModules()
    const events: string[] = []
    const fake = createFakeWindowsSecurity()
    fake.withDetachedStdHandles = <T>(fn: () => T): T => {
      events.push('detach')
      try {
        return fn()
      } finally {
        events.push('restore')
      }
    }
    setWindowsSecurityForTests(fake)
    crashReporterStart.mockImplementation(() => {
      events.push('crashReporter.start')
    })

    try {
      const started = startCrashpadCapture({ dumpDirectory: '/tmp/orca-test-crash-dumps' })
      expect(started).toBe(true)
      expect(events).toEqual(['detach', 'crashReporter.start', 'restore'])
    } finally {
      resetWindowsSecurityLoadForTests()
    }
  })

  it('restores std handles and does not retry when crashReporter.start throws on Windows', async () => {
    setPlatform('win32')
    const { setWindowsSecurityForTests, resetWindowsSecurityLoadForTests, startCrashpadCapture } =
      await loadModules()
    const events: string[] = []
    const fake = createFakeWindowsSecurity()
    fake.withDetachedStdHandles = <T>(fn: () => T): T => {
      events.push('detach')
      try {
        return fn()
      } finally {
        events.push('restore')
      }
    }
    setWindowsSecurityForTests(fake)
    crashReporterStart.mockImplementation(() => {
      events.push('crashReporter.start')
      throw new Error('CreateProcess failed')
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const started = startCrashpadCapture({ dumpDirectory: '/tmp/orca-test-crash-dumps' })
      expect(started).toBe(false)
      expect(events).toEqual(['detach', 'crashReporter.start', 'restore'])
      expect(errorSpy).toHaveBeenCalledOnce()
    } finally {
      resetWindowsSecurityLoadForTests()
    }
  })

  it('falls back to a no-op on Windows when the addon is unavailable or lacks the export', async () => {
    setPlatform('win32')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    let loaded = await loadModules()
    loaded.setWindowsSecurityForTests(null, 'missing binary')
    expect(loaded.startCrashpadCapture({ dumpDirectory: '/tmp/orca-test-crash-dumps' })).toBe(true)
    expect(crashReporterStart).toHaveBeenCalledTimes(1)
    loaded.resetWindowsSecurityLoadForTests()

    loaded = await loadModules()
    const stale = createFakeWindowsSecurity()
    stale.hasNativeExport = (name) => name !== 'withDetachedStdHandles'
    loaded.setWindowsSecurityForTests(stale)
    expect(loaded.startCrashpadCapture({ dumpDirectory: '/tmp/orca-test-crash-dumps' })).toBe(true)
    expect(crashReporterStart).toHaveBeenCalledTimes(2)
    expect(warnSpy).toHaveBeenCalledWith(
      '[startup] std handles stay attached around Crashpad; the addon build is stale'
    )
    loaded.resetWindowsSecurityLoadForTests()
  })

  it('leaves std-handle detachment untouched off Windows', async () => {
    setPlatform('darwin')
    const { setWindowsSecurityForTests, resetWindowsSecurityLoadForTests, startCrashpadCapture } =
      await loadModules()
    const fake = createFakeWindowsSecurity()
    let detached = false
    fake.withDetachedStdHandles = <T>(fn: () => T): T => {
      detached = true
      return fn()
    }
    setWindowsSecurityForTests(fake)

    try {
      expect(startCrashpadCapture({ dumpDirectory: '/tmp/orca-test-crash-dumps' })).toBe(true)
      expect(detached).toBe(false)
      expect(crashReporterStart).toHaveBeenCalledOnce()
    } finally {
      resetWindowsSecurityLoadForTests()
    }
  })
})
