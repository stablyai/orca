import { afterEach, describe, expect, it } from 'vitest'
import {
  setAppEnvironment,
  type AppEnvironment,
  type AppProcessMetric
} from '../../../shared/app-lifecycle/app-environment'
import { readOrcaChromiumProcessPids } from './orca-chromium-process-pids'
import { admitSelfInitiatedTreeKill } from './own-chromium-tree-kill-guard'
import {
  classifyWindowsTreeKillTarget,
  verifyWindowsTreeKillTarget
} from './windows-pty-root-identity'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const originalElectronVersion = process.versions.electron
const originalProcessType = process.type

function clearAppEnvironment(): void {
  Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
}

function installMetricsEnvironment(getAppMetrics: () => AppProcessMetric[]): void {
  const env: AppEnvironment = {
    getPath: () => '/tmp',
    getAppPath: () => '/tmp',
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics
  }
  setAppEnvironment(env)
}

function setElectronVersion(value: string | undefined): void {
  Object.defineProperty(process.versions, 'electron', {
    value,
    configurable: true,
    writable: true
  })
}

function setProcessType(value: typeof process.type | undefined): void {
  Object.defineProperty(process, 'type', {
    value,
    configurable: true,
    writable: true
  })
}

afterEach(() => {
  clearAppEnvironment()
  setElectronVersion(originalElectronVersion)
  setProcessType(originalProcessType)
})

describe('own-Chromium tree-kill guard fail-closed admission', () => {
  it('fails closed when getAppMetrics throws', () => {
    installMetricsEnvironment(() => {
      throw new Error('metrics unavailable')
    })

    expect(readOrcaChromiumProcessPids()).toBeNull()
    expect(
      admitSelfInitiatedTreeKill({ pid: 42_424, site: 'test-site', scope: 'win-taskkill-tree' })
    ).toBe(false)
  })

  it('fails closed in Electron browser main when AppEnvironment is absent or metrics are empty', () => {
    setProcessType('browser')
    clearAppEnvironment()

    expect(readOrcaChromiumProcessPids()).toBeNull()
    expect(
      admitSelfInitiatedTreeKill({ pid: 42_424, site: 'test-site', scope: 'win-taskkill-tree' })
    ).toBe(false)

    installMetricsEnvironment(() => [])
    expect(readOrcaChromiumProcessPids()).toBeNull()
    expect(
      admitSelfInitiatedTreeKill({ pid: 42_424, site: 'test-site', scope: 'win-taskkill-tree' })
    ).toBe(false)
  })

  it('does not fail closed under ELECTRON_RUN_AS_NODE or utilityProcess when process.type is not browser', () => {
    const rows = [
      { pid: 5000, ppid: 900 },
      { pid: 4242, ppid: 5000 }
    ]
    setElectronVersion('35.0.0')

    for (const nonBrowserType of [undefined, 'utility'] as const) {
      setProcessType(nonBrowserType)
      clearAppEnvironment()
      expect(readOrcaChromiumProcessPids()).toEqual(new Set())
      expect(
        admitSelfInitiatedTreeKill({ pid: 42_424, site: 'test-site', scope: 'win-taskkill-tree' })
      ).toBe(true)
      expect(classifyWindowsTreeKillTarget(4242, rows, 5000)).toBe('own')

      installMetricsEnvironment(() => [])
      expect(readOrcaChromiumProcessPids()).toEqual(new Set())
      expect(
        admitSelfInitiatedTreeKill({ pid: 42_424, site: 'test-site', scope: 'win-taskkill-tree' })
      ).toBe(true)
      expect(classifyWindowsTreeKillTarget(4242, rows, 5000)).toBe('own')
    }
  })

  it('admits non-self PIDs on a Node host with empty metrics while refusing process.pid', () => {
    setElectronVersion(undefined)
    setProcessType(undefined)
    installMetricsEnvironment(() => [])

    expect(readOrcaChromiumProcessPids()).toEqual(new Set())
    expect(
      admitSelfInitiatedTreeKill({ pid: 42_424, site: 'test-site', scope: 'win-taskkill-tree' })
    ).toBe(true)
    expect(
      admitSelfInitiatedTreeKill({
        pid: process.pid,
        site: 'test-site',
        scope: 'win-taskkill-tree'
      })
    ).toBe(false)
  })

  it('classifies Windows tree-kill targets as unknown when Chromium metrics are unreadable or explicitly null', async () => {
    const rows = [
      { pid: 5000, ppid: 900 },
      { pid: 4242, ppid: 5000 }
    ]
    expect(classifyWindowsTreeKillTarget(4242, rows, 5000, null)).toBe('unknown')
    await expect(
      verifyWindowsTreeKillTarget(4242, {
        readRows: async () => rows,
        ownerPid: 5000,
        ownChromiumPids: null,
        platform: 'win32'
      })
    ).resolves.toBe('unknown')
  })
})
