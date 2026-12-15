// Stage 2 ships in code, staged by percent: no policy is published any more. With none cached, the
// code's rollout decides by the install's 0–99 bucket and needs no download; a cached policy that
// names Stage 2, or blocks, still decides instead.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import { configureWslHostsGateFromDisk } from './wsl-host-gate-startup'
import { wslHostsPolicyCacheFileName } from './wsl-hosts-policy-live-update'
import {
  noteWslMoveAutoMoveDownloadFailed,
  noteWslMoveAutoMoveLive,
  resetWslMoveAutoMoveForTests,
  wslMoveAutoMoveEffectivePercent,
  wslMoveAutoMovesBridgeProjectsForInstall
} from './wsl-move-auto-move-policy'
import { PACKAGED, installWithBucket } from './wsl-move-auto-move-install.test-support'

// Ships at 0; pinned to 10 here so the inside/outside split stays covered.
vi.mock('../../../shared/wsl-move/wsl-move-rollout-stage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT: 10
}))

const INSIDE = installWithBucket((bucket) => bucket < WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
const OUTSIDE = installWithBucket((bucket) => bucket >= WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
const AT_EDGE = installWithBucket((bucket) => bucket === WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)

describe('Stage 2’s rollout in code', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-stage2-code-'))
    vi.unstubAllEnvs()
    resetWslMoveAutoMoveForTests()
  })
  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  const cachePolicy = (fields: Record<string, unknown>): void =>
    writeFileSync(
      join(userDataPath, wslHostsPolicyCacheFileName('stable')),
      JSON.stringify({ version: 1, revision: 1, wslHosts: 'allow', ...fields })
    )

  it('ships at 0 percent', async () => {
    const shipped = await vi.importActual<{ WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT: number }>(
      '../../../shared/wsl-move/wsl-move-rollout-stage'
    )
    expect(shipped.WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT).toBe(0)
  })

  it('is on, with no policy and no download, for an install whose bucket is under the percent', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    // No release carries a policy any more: the download is unpublished, which changes nothing.
    noteWslMoveAutoMoveDownloadFailed('unavailable')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(true)
    expect(wslMoveAutoMoveEffectivePercent()).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
  })

  it('is off for an install whose bucket is the percent or above', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(AT_EDGE)).toBe(false)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(OUTSIDE)).toBe(false)
  })

  it('is off for an install with no bucket', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(undefined)).toBe(false)
  })

  it('is off when a cached policy turns it off or blocks WSL hosts', async () => {
    cachePolicy({ autoMoveStage2Hardened: false })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    noteWslMoveAutoMoveLive(false)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)

    resetWslMoveAutoMoveForTests()
    cachePolicy({ wslHosts: 'block' })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)
  })

  it('takes a cached policy’s percent over the code’s, once a download confirms it', async () => {
    cachePolicy({ autoMoveStage2Hardened: 100 })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    // A policy's value waits for this run's download, as before.
    expect(wslMoveAutoMovesBridgeProjectsForInstall(OUTSIDE)).toBe(false)
    noteWslMoveAutoMoveLive(100)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(OUTSIDE)).toBe(true)
  })

  it('reaches packaged builds of every release channel', async () => {
    for (const version of [
      '1.4.310',
      '1.4.310-rc.1',
      '1.4.310-hourly.202612141200',
      '1.4.310-adhoc.20261214120000'
    ]) {
      resetWslMoveAutoMoveForTests()
      await configureWslHostsGateFromDisk(userDataPath, version, PACKAGED)
      expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE), version).toBe(true)
    }
  })

  it('never reaches an unpackaged dev run, nor a version with no release channel', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.4.310', { isPackaged: false })
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)
    for (const version of ['0.0.0-dev', '']) {
      resetWslMoveAutoMoveForTests()
      await configureWslHostsGateFromDisk(userDataPath, version, PACKAGED)
      expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE), version).toBe(false)
    }
  })

  it('reads an unreadable cache as no policy, so the code’s rollout applies', async () => {
    writeFileSync(join(userDataPath, wslHostsPolicyCacheFileName('stable')), '{not json')
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(true)
  })

  it('stays off when the launch environment closed the gate', async () => {
    vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', '0')
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)
  })

  it('turns off for the run on an unreadable download', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3', PACKAGED)
    noteWslMoveAutoMoveDownloadFailed('rejected')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)
  })
})
