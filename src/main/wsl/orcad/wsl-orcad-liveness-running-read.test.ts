// An idle WSL host must not cost a `wsl.exe --list --running` per liveness heartbeat when the
// distro was just proven running by a watcher frame or another background read.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroCatalog from '../discovery/distro-catalog'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import { trackWslDistroSeenRunning } from '../discovery/wsl-distro-seen-running'
import { resolveRunningWslDistros } from '../discovery/wsl-running-distro-cache'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import { readWslOrcadLivenessRunning } from './wsl-orcad-liveness-running-read'

const wsl = vi.hoisted((): { listed: string[]; lists: number } => ({ listed: [], lists: 0 }))
// Only wsl.exe is faked: the running-list cache, its anchors and the stop windows are real.
vi.mock('../discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(async () => {
      wsl.lists += 1
      return [...wsl.listed]
    }, options)
}))

/** One real (faked) list, as the Git status gate or any other background read would take. */
async function listNow(listed: string[]): Promise<void> {
  wsl.listed = listed
  await resolveRunningWslDistros(async () => {
    wsl.lists += 1
    return [...listed]
  })
}

/** Runs a read to completion; one that must wait out a stop's settle window gets the time to. */
async function read(
  target: Parameters<typeof readWslOrcadLivenessRunning>[0]
): ReturnType<typeof readWslOrcadLivenessRunning> {
  const pending = readWslOrcadLivenessRunning(target)
  await vi.advanceTimersByTimeAsync(1_000)
  return pending
}

// One fake clock for the whole block: the running-list cache outlives a test and answers by probe start.
describe('readWslOrcadLivenessRunning', () => {
  const platform = process.platform

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })

  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.useRealTimers()
  })

  beforeEach(async () => {
    // Age out whatever list an earlier test left behind.
    await vi.advanceTimersByTimeAsync(WSL_UNC_RUNNING_LEASE_MS + 1_000)
  })

  it('answers a heartbeat from a list another read took within the lease while a watch proves orcad', async () => {
    await listNow(['Ubuntu'])
    await vi.advanceTimersByTimeAsync(5_000)
    wsl.lists = 0

    const answer = await read({ distro: 'Ubuntu', trigger: 'heartbeat', watchProving: true })

    expect(answer).toEqual({ status: 'confirmed', distros: ['Ubuntu'] })
    expect(wsl.lists).toBe(0)
  })

  // E9: with no proving watch, nothing reports a `wsl --terminate` since that list.
  it('lists afresh for a heartbeat with no proving watch, however recent the list', async () => {
    await listNow(['Unwatched'])
    wsl.listed = []
    wsl.lists = 0

    const answer = await read({ distro: 'Unwatched', trigger: 'heartbeat', watchProving: false })

    expect(answer).toEqual({ status: 'confirmed', distros: [] })
    expect(wsl.lists).toBe(1)
  })

  it('answers a heartbeat from a live WSL watcher without any list', async () => {
    const watcher = trackWslDistroSeenRunning('Watched')
    watcher.note()
    await vi.advanceTimersByTimeAsync(1_000)
    wsl.lists = 0

    const answer = await read({ distro: 'Watched', trigger: 'heartbeat' })

    expect(answer).toEqual({ status: 'confirmed', distros: ['Watched'] })
    expect(wsl.lists).toBe(0)
    watcher.release()
  })

  it('lists afresh for a heartbeat once the last list is older than the lease', async () => {
    await listNow(['Ubuntu'])
    await vi.advanceTimersByTimeAsync(WSL_UNC_RUNNING_LEASE_MS + 1)
    wsl.lists = 0

    await read({ distro: 'Ubuntu', trigger: 'heartbeat', watchProving: true })

    expect(wsl.lists).toBe(1)
  })

  // A recent "stopped" may predate a user start; only proof of running is reused.
  it('lists afresh for a heartbeat when the recent list did not name the distro', async () => {
    await listNow([])
    wsl.listed = ['Ubuntu']
    wsl.lists = 0

    const answer = await read({ distro: 'Ubuntu', trigger: 'heartbeat', watchProving: true })

    expect(answer).toEqual({ status: 'confirmed', distros: ['Ubuntu'] })
    expect(wsl.lists).toBe(1)
  })

  // E9: a link died since the list; it may be stopping, so the old list proves nothing.
  it('does not reuse a list taken before a possible stop', async () => {
    await listNow(['Stopping'])
    noteWslDistroMayHaveStopped('Stopping')
    wsl.listed = []
    wsl.lists = 0

    const answer = await read({ distro: 'Stopping', trigger: 'heartbeat', watchProving: true })

    expect(answer).toEqual({ status: 'confirmed', distros: [] })
    expect(wsl.lists).toBe(1)
  })

  it('always lists afresh for a re-verify', async () => {
    await listNow(['Verified'])
    wsl.lists = 0

    await read({ distro: 'Verified', trigger: { source: 'verify' } })

    expect(wsl.lists).toBe(1)
  })
})
