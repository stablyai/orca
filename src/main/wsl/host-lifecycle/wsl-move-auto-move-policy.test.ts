import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureWslHostsGateFromDisk } from './wsl-host-gate-startup'
import { wslHostsPolicyCacheFileName } from './wsl-hosts-policy-live-update'
import {
  noteWslMoveAutoMoveAtLaunch,
  noteWslMoveAutoMoveDownloadFailed,
  noteWslMoveAutoMoveLive,
  onWslMoveAutoMoveChanged,
  resetWslMoveAutoMoveForTests,
  wslMoveAutoMoveBucket,
  wslMoveAutoMovesBridgeProjectsForInstall
} from './wsl-move-auto-move-policy'
import { INSTALL_OUTSIDE_CODE_ROLLOUT, PACKAGED } from './wsl-move-auto-move-install.test-support'

// A fixed percent keeps an install outside the rollout to test with.
vi.mock('../../../shared/wsl-move/wsl-move-rollout-stage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT: 50
}))

const INSTALL = INSTALL_OUTSIDE_CODE_ROLLOUT

describe('this run’s Stage 2 switch', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-auto-move-'))
    vi.unstubAllEnvs()
    resetWslMoveAutoMoveForTests()
  })
  // Shared-worker files keep this module's state: leave it as the next file expects.
  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
    vi.unstubAllEnvs()
    resetWslMoveAutoMoveForTests()
  })

  const cachePolicy = (fields: Record<string, unknown>): void =>
    writeFileSync(
      join(userDataPath, wslHostsPolicyCacheFileName('stable')),
      JSON.stringify({ version: 1, revision: 1, wslHosts: 'allow', ...fields })
    )

  it('takes the cached policy at launch over the code’s rollout', async () => {
    // Without one, the code's rollout, which this install is outside.
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
    cachePolicy({ autoMoveStage2Hardened: true })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
  })

  it("waits for this run's download before it is on, and an unreachable one keeps it waiting", async () => {
    cachePolicy({ autoMoveStage2Hardened: true })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
    noteWslMoveAutoMoveDownloadFailed('unavailable')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
    // A later outage keeps what this run's download confirmed.
    noteWslMoveAutoMoveDownloadFailed('unavailable')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
  })

  it('turns off for the run on an unreadable download, as a kill switch with a typo', () => {
    noteWslMoveAutoMoveAtLaunch(true)
    noteWslMoveAutoMoveLive(true)
    noteWslMoveAutoMoveDownloadFailed('rejected')
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
  })

  it('stays off when the launch environment closed the gate', async () => {
    vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', '0')
    cachePolicy({ autoMoveStage2Hardened: true })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
  })

  it('never lets a download turn it on mid-run', () => {
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
  })

  it('keeps it off for the rest of the run once a download turns it off', () => {
    const changed = vi.fn()
    const stop = onWslMoveAutoMoveChanged(changed)
    noteWslMoveAutoMoveAtLaunch(true)
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
    noteWslMoveAutoMoveLive(false)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
    // Once when the first download confirmed it, once when the second turned it off.
    expect(changed).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keeps a switch-off downloaded before the launch read', async () => {
    noteWslMoveAutoMoveLive(false)
    cachePolicy({ autoMoveStage2Hardened: true })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
  })

  it('buckets each install stably, and a percent takes only the installs below it', () => {
    const bucket = wslMoveAutoMoveBucket(INSTALL)
    expect(bucket).toBe(wslMoveAutoMoveBucket(INSTALL))
    expect(bucket).toBeGreaterThanOrEqual(0)
    expect(bucket).toBeLessThan(100)
    expect(wslMoveAutoMoveBucket(undefined)).toBeNull()
    noteWslMoveAutoMoveLive(true)
    noteWslMoveAutoMoveAtLaunch(bucket! + 1)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
    noteWslMoveAutoMoveAtLaunch(bucket!)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
  })
})
