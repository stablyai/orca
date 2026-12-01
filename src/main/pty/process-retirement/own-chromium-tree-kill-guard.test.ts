import { afterEach, describe, expect, it } from 'vitest'
import {
  setAppEnvironment,
  type AppEnvironment,
  type AppProcessMetric
} from '../../../shared/app-lifecycle/app-environment'
import { readOrcaChromiumProcessPids } from './orca-chromium-process-pids'
import { admitSelfInitiatedTreeKill } from './own-chromium-tree-kill-guard'
import { classifyWindowsTreeKillTarget } from './windows-pty-root-identity'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const originalElectronVersion = process.versions.electron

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

afterEach(() => {
  clearAppEnvironment()
  setElectronVersion(originalElectronVersion)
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

  it('fails closed in Electron when AppEnvironment is absent or metrics are empty', () => {
    setElectronVersion('35.0.0')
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

  it('admits non-self PIDs on a Node host with empty metrics while refusing process.pid', () => {
    setElectronVersion(undefined)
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

  it('classifies Windows tree-kill targets as unknown when Chromium metrics are unreadable', () => {
    const rows = [
      { pid: 5000, ppid: 900 },
      { pid: 4242, ppid: 5000 }
    ]
    expect(classifyWindowsTreeKillTarget(4242, rows, 5000, null)).toBe('unknown')
  })
})
