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
  wslMoveAutoMoveBucket,
  wslMoveAutoMoveEffectivePercent,
  wslMoveAutoMovesBridgeProjectsForInstall
} from './wsl-move-auto-move-policy'

/** An install id whose bucket the predicate accepts. */
function installWhere(accept: (bucket: number) => boolean): string {
  for (let index = 0; index < 10_000; index++) {
    const id = `install-${index}`
    if (accept(wslMoveAutoMoveBucket(id)!)) {
      return id
    }
  }
  return 'no-install-in-range'
}

const INSIDE = installWhere((bucket) => bucket < WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
const OUTSIDE = installWhere((bucket) => bucket >= WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
const AT_EDGE = installWhere((bucket) => bucket === WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)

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

  it('ships at 10 percent', () => {
    expect(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT).toBe(10)
  })

  it('is on, with no policy and no download, for an install whose bucket is under the percent', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    // No release carries a policy any more: the download is unpublished, which changes nothing.
    noteWslMoveAutoMoveDownloadFailed('unavailable')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(true)
    expect(wslMoveAutoMoveEffectivePercent()).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
  })

  it('is off for an install whose bucket is the percent or above', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(AT_EDGE)).toBe(false)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(OUTSIDE)).toBe(false)
  })

  it('is off for an install with no bucket', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(undefined)).toBe(false)
  })

  it('is off when a cached policy turns it off or blocks WSL hosts', async () => {
    cachePolicy({ autoMoveStage2Hardened: false })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    noteWslMoveAutoMoveLive(false)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)

    resetWslMoveAutoMoveForTests()
    cachePolicy({ wslHosts: 'block' })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)
  })

  it('takes a cached policy’s percent over the code’s, once a download confirms it', async () => {
    cachePolicy({ autoMoveStage2Hardened: 100 })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    // A policy's value waits for this run's download, as before.
    expect(wslMoveAutoMovesBridgeProjectsForInstall(OUTSIDE)).toBe(false)
    noteWslMoveAutoMoveLive(100)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(OUTSIDE)).toBe(true)
  })

  it('stays off when the launch environment closed the gate', async () => {
    vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', '0')
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)
  })

  it('turns off for the run on an unreadable download', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    noteWslMoveAutoMoveDownloadFailed('rejected')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSIDE)).toBe(false)
  })
})
