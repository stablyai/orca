import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WSL_HOSTS_INTERNAL_GATE_ENV } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { configureWslHostsGateFromDisk } from './wsl-host-gate-startup'
import { adoptWslHostsGate, resolvedWslHostsGate } from './wsl-host-gate'
import { wslHostsPolicyCacheFileName } from './wsl-hosts-policy-live-update'
import { resetWslBridgeOfflineForTests, wslBridgeOffline } from './wsl-bridge-offline'
import { PACKAGED } from './wsl-move-auto-move-install.test-support'

const STABLE = '1.4.400'
const PRERELEASE = '1.4.400-rc.1'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('the bridge offline gate at launch', () => {
  let userDataPath: string
  const cache = (fields: Record<string, unknown>, channel: 'stable' | 'next' = 'stable'): void =>
    writeFileSync(
      join(userDataPath, wslHostsPolicyCacheFileName(channel)),
      JSON.stringify({ version: 1, revision: 1, wslHosts: 'allow', ...fields })
    )

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-bridge-offline-'))
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv(WSL_HOSTS_INTERNAL_GATE_ENV, '1')
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
    resetWslBridgeOfflineForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('defaults off: no cached policy, or one without the field', async () => {
    await configureWslHostsGateFromDisk(userDataPath, STABLE, PACKAGED)
    expect(wslBridgeOffline()).toBe(false)
    cache({ autoMoveStage2Hardened: true })
    await configureWslHostsGateFromDisk(userDataPath, STABLE, PACKAGED)
    expect(wslBridgeOffline()).toBe(false)
  })

  it('turns on from the cached policy, and a block keeps it on', async () => {
    cache({ bridgeOffline: true })
    await configureWslHostsGateFromDisk(userDataPath, STABLE, PACKAGED)
    expect(wslBridgeOffline()).toBe(true)
    cache({ wslHosts: 'block', bridgeOffline: true })
    await configureWslHostsGateFromDisk(userDataPath, STABLE, PACKAGED)
    expect(wslBridgeOffline()).toBe(true)
  })

  it('never turns on with the internal gate closed', async () => {
    cache({ bridgeOffline: true })
    vi.stubEnv(WSL_HOSTS_INTERNAL_GATE_ENV, '0')
    vi.stubEnv('ORCA_QA_WSL_BRIDGE_OFFLINE', 'on')
    await configureWslHostsGateFromDisk(userDataPath, PRERELEASE, PACKAGED)
    expect(wslBridgeOffline()).toBe(false)
  })

  it('takes the QA override on a prerelease, either way', async () => {
    vi.stubEnv('ORCA_QA_WSL_BRIDGE_OFFLINE', 'on')
    await configureWslHostsGateFromDisk(userDataPath, PRERELEASE, PACKAGED)
    expect(wslBridgeOffline()).toBe(true)
    cache({ bridgeOffline: true }, 'next')
    vi.stubEnv('ORCA_QA_WSL_BRIDGE_OFFLINE', 'off')
    await configureWslHostsGateFromDisk(userDataPath, PRERELEASE, PACKAGED)
    expect(wslBridgeOffline()).toBe(false)
  })

  it("hands main's answer to a backend core", async () => {
    cache({ bridgeOffline: true })
    await configureWslHostsGateFromDisk(userDataPath, STABLE, PACKAGED)
    const gate = resolvedWslHostsGate()
    resetWslBridgeOfflineForTests()
    adoptWslHostsGate(gate)
    expect(wslBridgeOffline()).toBe(true)
    // An older main sends no field: off.
    adoptWslHostsGate({ ...gate, bridgeOffline: undefined })
    expect(wslBridgeOffline()).toBe(false)
  })
})
