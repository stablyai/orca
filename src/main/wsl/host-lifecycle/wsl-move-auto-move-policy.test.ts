import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureWslHostsGateFromDisk } from './wsl-host-gate-startup'
import { wslHostsPolicyCacheFileName } from './wsl-hosts-policy-live-update'
import {
  noteWslMoveAutoMoveAtLaunch,
  noteWslMoveAutoMoveLive,
  onWslMoveAutoMoveChanged,
  wslMoveAutoMoveBucket,
  wslMoveAutoMovesBridgeProjectsForInstall
} from './wsl-move-auto-move-policy'

const INSTALL = 'install-a'

describe('this run’s Stage 2 switch', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-auto-move-'))
    vi.unstubAllEnvs()
    noteWslMoveAutoMoveAtLaunch(false)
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

  it('takes the cached policy at launch, and stays off without one', async () => {
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
    cachePolicy({ autoMove: true })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
  })

  it('stays off when the launch environment closed the gate', async () => {
    vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', '0')
    cachePolicy({ autoMove: true })
    await configureWslHostsGateFromDisk(userDataPath, '1.2.3')
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
  })

  it('lets a download turn it off mid-run, but never on', () => {
    const changed = vi.fn()
    const stop = onWslMoveAutoMoveChanged(changed)
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)

    noteWslMoveAutoMoveAtLaunch(true)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
    noteWslMoveAutoMoveLive(false)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
    expect(changed).toHaveBeenCalledTimes(2)
    stop()
  })

  it('buckets each install stably, and a percent takes only the installs below it', () => {
    const bucket = wslMoveAutoMoveBucket(INSTALL)
    expect(bucket).toBe(wslMoveAutoMoveBucket(INSTALL))
    expect(bucket).toBeGreaterThanOrEqual(0)
    expect(bucket).toBeLessThan(100)
    expect(wslMoveAutoMoveBucket(undefined)).toBeNull()
    noteWslMoveAutoMoveAtLaunch(bucket! + 1)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(true)
    noteWslMoveAutoMoveAtLaunch(bucket!)
    expect(wslMoveAutoMovesBridgeProjectsForInstall(INSTALL)).toBe(false)
  })
})
