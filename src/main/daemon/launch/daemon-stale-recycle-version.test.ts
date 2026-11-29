import { afterEach, describe, expect, it } from 'vitest'
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { resolveStaleDaemonRecycleVersion } from './daemon-launch-paths'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true
  })
}

function installAppEnv(opts: { packaged: boolean; version: string }): void {
  const env: AppEnvironment = {
    getPath: () => '/tmp/userData',
    getAppPath: () => '/tmp/app',
    getVersion: () => opts.version,
    isPackaged: () => opts.packaged,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  setAppEnvironment(env)
}

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(process, 'platform', originalPlatform)
  }
})

describe('resolveStaleDaemonRecycleVersion', () => {
  it('returns null when unpackaged even when onEveryPlatform is enabled', () => {
    installAppEnv({ packaged: false, version: '1.4.214' })
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      setPlatform(platform)
      expect(resolveStaleDaemonRecycleVersion(true)).toBeNull()
    }
  })

  it('returns the app version on Windows, Linux, and macOS when onEveryPlatform is true', () => {
    installAppEnv({ packaged: true, version: '1.4.214' })
    for (const platform of ['win32', 'linux', 'darwin'] as const) {
      setPlatform(platform)
      expect(resolveStaleDaemonRecycleVersion(true)).toBe('1.4.214')
    }
  })

  it('returns null off macOS when onEveryPlatform is false', () => {
    installAppEnv({ packaged: true, version: '1.4.214' })
    setPlatform('win32')
    expect(resolveStaleDaemonRecycleVersion(false)).toBeNull()
    setPlatform('linux')
    expect(resolveStaleDaemonRecycleVersion(false)).toBeNull()
    setPlatform('darwin')
    expect(resolveStaleDaemonRecycleVersion(false)).toBe('1.4.214')
  })
})
