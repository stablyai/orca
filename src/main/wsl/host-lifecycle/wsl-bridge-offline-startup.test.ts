import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WSL_HOSTS_INTERNAL_GATE_ENV } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { configureWslHostsGateFromDisk } from './wsl-host-gate-startup'
import { adoptWslHostsGate, resolvedWslHostsGate } from './wsl-host-gate'
import { wslHostsPolicyCacheFileName } from './wsl-hosts-policy-live-update'
import {
  WSL_BRIDGE_OFFLINE_DEFAULT_ROLLOUT_PERCENT,
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT
} from '../../../shared/wsl-move/wsl-move-rollout-stage'
import {
  assertWslBridgePathOnline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  wslBridgeOffline,
  wslBridgeOfflineDistroOfPath,
  wslBridgeOfflineProjectRoots
} from './wsl-bridge-offline'
import {
  resetWslBridgeOfflineRolloutForTests,
  resolveWslBridgeOfflineForInstall,
  wslBridgeOfflineState
} from './wsl-bridge-offline-rollout'
import { resetWslMoveAutoMoveForTests } from './wsl-move-auto-move-policy'
import { PACKAGED, installWithBucket } from './wsl-move-auto-move-install.test-support'

const STABLE = '1.4.400'
const PRERELEASE = '1.4.400-rc.1'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
// Inside and outside the Stage 2 rollout the code ships, by the shared bucket.
const IN_STAGE2 = installWithBucket((bucket) => bucket < WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
const OUT_OF_STAGE2 = installWithBucket(
  (bucket) => bucket >= WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT
)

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
    resetWslMoveAutoMoveForTests()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
    resetWslBridgeOfflineForTests()
    resetWslBridgeOfflineRolloutForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  /** Launch, then the store loads with this install's id. */
  const launch = async (installId: string, version = STABLE): Promise<void> => {
    await configureWslHostsGateFromDisk(userDataPath, version, PACKAGED)
    resolveWslBridgeOfflineForInstall(installId)
  }

  it('ships dormant: no install is offline without a policy that turns it on', async () => {
    expect(WSL_BRIDGE_OFFLINE_DEFAULT_ROLLOUT_PERCENT).toBe(0)
    for (let index = 0; index < 200; index++) {
      resetWslMoveAutoMoveForTests()
      await launch(`install-${index}`)
      expect(wslBridgeOffline()).toBe(false)
    }
    expect(wslBridgeOfflineState()).toBe('off')
    cache({ autoMoveStage2Hardened: true })
    await launch(IN_STAGE2)
    expect(wslBridgeOffline()).toBe(false)
  })

  it('takes a cached policy over the code’s rollout, for an install Stage 2 moves for', async () => {
    cache({ bridgeOffline: true })
    await launch(IN_STAGE2)
    expect(wslBridgeOffline()).toBe(true)
    expect(wslBridgeOfflineState()).toBe('on')
  })

  it('is never offline outside Stage 2, even at 100 percent', async () => {
    cache({ bridgeOffline: true })
    await launch(OUT_OF_STAGE2)
    expect(wslBridgeOffline()).toBe(false)
    expect(wslBridgeOfflineState()).toBe('rollout_out')
    // Nor with no install id to bucket by.
    resetWslMoveAutoMoveForTests()
    await configureWslHostsGateFromDisk(userDataPath, STABLE, PACKAGED)
    resolveWslBridgeOfflineForInstall(undefined)
    expect(wslBridgeOffline()).toBe(false)
  })

  it('waits for the install: nothing is offline between launch and the store', async () => {
    cache({ bridgeOffline: true })
    await configureWslHostsGateFromDisk(userDataPath, STABLE, PACKAGED)
    expect(wslBridgeOffline()).toBe(false)
    resolveWslBridgeOfflineForInstall(IN_STAGE2)
    expect(wslBridgeOffline()).toBe(true)
  })

  it('is off under a block, which turns Stage 2 off too', async () => {
    cache({ wslHosts: 'block', bridgeOffline: true })
    await launch(IN_STAGE2)
    expect(wslBridgeOffline()).toBe(false)
  })

  it('never turns on with the internal gate closed', async () => {
    cache({ bridgeOffline: true })
    vi.stubEnv(WSL_HOSTS_INTERNAL_GATE_ENV, '0')
    vi.stubEnv('ORCA_QA_WSL_BRIDGE_OFFLINE', 'on')
    await launch(IN_STAGE2, PRERELEASE)
    expect(wslBridgeOffline()).toBe(false)
  })

  it('takes the QA override on a prerelease, either way, without waiting for Stage 2', async () => {
    vi.stubEnv('ORCA_QA_WSL_BRIDGE_OFFLINE', 'on')
    await configureWslHostsGateFromDisk(userDataPath, PRERELEASE, PACKAGED)
    expect(wslBridgeOffline()).toBe(true)
    resolveWslBridgeOfflineForInstall(OUT_OF_STAGE2)
    expect(wslBridgeOffline()).toBe(true)
    cache({ bridgeOffline: true }, 'next')
    vi.stubEnv('ORCA_QA_WSL_BRIDGE_OFFLINE', 'off')
    await launch(IN_STAGE2, PRERELEASE)
    expect(wslBridgeOffline()).toBe(false)
  })

  it('never takes the QA override on a packaged stable build', async () => {
    vi.stubEnv('ORCA_QA_WSL_BRIDGE_OFFLINE', 'on')
    await launch(IN_STAGE2, STABLE)
    expect(wslBridgeOffline()).toBe(false)
    expect(wslBridgeOfflineState()).toBe('off')
  })

  it('leaves a project Stage 2 already moved alone, and covers the one it hasn’t', async () => {
    cache({ bridgeOffline: true })
    await launch(IN_STAGE2)
    const unmoved = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\left'
    // After the move the row runs on the distro's host; seen from Windows its files are still
    // under the distro, but nothing reaches them through the bridge.
    const moved = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\moved'
    setWslBridgeOfflineProjectRoots(() =>
      wslBridgeOfflineProjectRoots({
        getRepos: () => [
          { id: 'left', path: unmoved, executionHostId: 'local' },
          { id: 'moved', path: moved, executionHostId: 'runtime:wsl-ubuntu' }
        ],
        getFolderWorkspaces: () => [],
        getAllWorktreeMeta: () => ({})
      })
    )
    expect(wslBridgeOfflineDistroOfPath(unmoved)).toBe('Ubuntu')
    expect(wslBridgeOfflineDistroOfPath(moved)).toBeNull()
    expect(() => assertWslBridgePathOnline(`${moved}\\src`)).not.toThrow()
  })

  it("hands main's answer to a backend core", async () => {
    cache({ bridgeOffline: true })
    await launch(IN_STAGE2)
    const gate = resolvedWslHostsGate()
    resetWslBridgeOfflineForTests()
    adoptWslHostsGate(gate)
    expect(wslBridgeOffline()).toBe(true)
    // An older main sends no field: off.
    adoptWslHostsGate({ ...gate, bridgeOffline: undefined })
    expect(wslBridgeOffline()).toBe(false)
  })
})
