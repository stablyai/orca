// The bridge offline rollout in code, mocked here at 5 percent, under
// Stage 2's percent, by the same install bucket.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WSL_HOSTS_INTERNAL_GATE_ENV } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { configureWslHostsGateFromDisk } from './wsl-host-gate-startup'
import { wslHostsPolicyCacheFileName } from './wsl-hosts-policy-live-update'
import { resetWslBridgeOfflineForTests, wslBridgeOffline } from './wsl-bridge-offline'
import {
  noteWslBridgeOfflineAtLaunch,
  resetWslBridgeOfflineRolloutForTests,
  resolveWslBridgeOfflineForInstall,
  wslBridgeOfflineState
} from './wsl-bridge-offline-rollout'
import {
  noteWslMoveAutoMoveAtLaunch,
  resetWslMoveAutoMoveForTests,
  wslMoveAutoMoveBucket
} from './wsl-move-auto-move-policy'
import { PACKAGED, installWithBucket } from './wsl-move-auto-move-install.test-support'

vi.mock('../../../shared/wsl-move/wsl-move-rollout-stage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT: 100,
  WSL_BRIDGE_OFFLINE_DEFAULT_ROLLOUT_PERCENT: 5
}))

const STABLE = '1.4.400'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
// Where the move orchestrator runs, with the WSL hosts setting on and automatic moves allowed.
const CAN_MOVE = true
const INSIDE = installWithBucket((bucket) => bucket < 5)
// In Stage 2, outside the bridge's 5.
const STAGE2_ONLY = installWithBucket((bucket) => bucket >= 5 && bucket < 10)

describe('the bridge offline rollout in code', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-bridge-offline-code-'))
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv(WSL_HOSTS_INTERNAL_GATE_ENV, '1')
    resetWslMoveAutoMoveForTests()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
    resetWslBridgeOfflineForTests()
    resetWslBridgeOfflineRolloutForTests()
    resetWslMoveAutoMoveForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const launch = async (
    installId: string,
    version = STABLE,
    packaging: { isPackaged: boolean } = PACKAGED
  ): Promise<void> => {
    await configureWslHostsGateFromDisk(userDataPath, version, packaging)
    resolveWslBridgeOfflineForInstall(installId, CAN_MOVE)
  }

  it('reaches an install inside its percent and Stage 2’s, and no other', async () => {
    await launch(INSIDE)
    expect(wslBridgeOffline()).toBe(true)
    expect(wslBridgeOfflineState()).toBe('rollout_in')
    resetWslMoveAutoMoveForTests()
    await launch(STAGE2_ONLY)
    expect(wslBridgeOffline()).toBe(false)
    expect(wslBridgeOfflineState()).toBe('rollout_out')
  })

  it('splits installs by bucket at its percent', () => {
    // Stage 2 everywhere, so only the bridge's own percent decides.
    noteWslMoveAutoMoveAtLaunch(100, true)
    for (let index = 0; index < 300; index++) {
      const id = `install-${index}`
      noteWslBridgeOfflineAtLaunch({ percent: 30 })
      resolveWslBridgeOfflineForInstall(id, CAN_MOVE)
      expect(wslBridgeOffline(), id).toBe(wslMoveAutoMoveBucket(id)! < 30)
    }
  })

  it('keeps an install online that the bridge percent reaches but Stage 2 doesn’t', () => {
    // Impossible while the bridge's percent nests inside Stage 2's; guarded anyway.
    noteWslMoveAutoMoveAtLaunch(5, true)
    for (let index = 0; index < 300; index++) {
      const id = `install-${index}`
      const bucket = wslMoveAutoMoveBucket(id)!
      noteWslBridgeOfflineAtLaunch({ percent: 30 })
      resolveWslBridgeOfflineForInstall(id, CAN_MOVE)
      expect(wslBridgeOffline(), id).toBe(bucket < 5)
    }
  })

  it('never reaches an unpackaged run or a 0.0.0 build', async () => {
    for (const [version, packaging] of [
      [STABLE, { isPackaged: false }],
      ['0.0.0-dev', PACKAGED]
    ] as const) {
      await configureWslHostsGateFromDisk(userDataPath, version, packaging)
      // Stage 2 on regardless, so only the bridge's own rule decides.
      noteWslMoveAutoMoveAtLaunch(100, true)
      resolveWslBridgeOfflineForInstall(INSIDE, CAN_MOVE)
      expect(wslBridgeOffline(), version).toBe(false)
    }
  })

  it('gives way to a cached policy that turns it off', async () => {
    writeFileSync(
      join(userDataPath, wslHostsPolicyCacheFileName('stable')),
      JSON.stringify({ version: 1, revision: 1, wslHosts: 'allow', bridgeOffline: false })
    )
    await launch(INSIDE)
    expect(wslBridgeOffline()).toBe(false)
    expect(wslBridgeOfflineState()).toBe('off')
  })
})
