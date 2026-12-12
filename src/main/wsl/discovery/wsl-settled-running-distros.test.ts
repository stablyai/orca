// Background scan roots and the transcript watcher guard read the whole running list: a distro a
// link just died in can still be on it while WSL stops it, and a touch of its share would boot it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from './distro-catalog'

const wsl = vi.hoisted((): { listed: string[] } => ({ listed: [] }))

// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('./distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } = await import('./wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    getWslHomeAsync: async (distro: string) => `\\\\wsl.localhost\\${distro}\\home\\me`,
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) => resolveRunningWslDistros(async () => [...wsl.listed], options)
  }
})

import { noteWslDistroMayHaveStopped } from './wsl-background-distro-gate'
import { rememberWslHome } from './wsl-home-cache'
import { readRunningWslHomeDirsUnlessStopped } from './wsl-home-unless-stopped'
import { filterPathsToRunningWslDistrosAsync } from '../filesystem/wsl-running-path-filter'

const platform = process.platform
// The gate's notes and the list cache are module-wide: each test stops its own distro.
let distroId = 0
let distro = ''

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  distro = `Stopping${++distroId}`
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
})

/** A link into `distro` dies; a list 2 s on still names it (`wsl -t` takes seconds), and the stop ends at 3 s. */
async function whileStopping<T>(read: () => Promise<T>): Promise<T> {
  noteWslDistroMayHaveStopped(distro)
  wsl.listed = [distro]
  await vi.advanceTimersByTimeAsync(2_000)
  const result = read()
  await vi.advanceTimersByTimeAsync(1_000)
  wsl.listed = []
  await vi.advanceTimersByTimeAsync(10_000)
  return result
}

it('hands the background scan no home of a distro listed while it stops', async () => {
  // A cached home skips the per-distro read, so only the list decides.
  rememberWslHome(distro, `\\\\wsl.localhost\\${distro}\\home\\me`)
  const read = await whileStopping(() => readRunningWslHomeDirsUnlessStopped())
  expect(read).toEqual({ homes: [], confirmed: true })
})

it('keeps the transcript watcher off a distro listed while it stops', async () => {
  const path = `\\\\wsl.localhost\\${distro}\\home\\me\\.codex\\sessions\\a.jsonl`
  expect(await whileStopping(() => filterPathsToRunningWslDistrosAsync([path]))).toEqual([])
})

it('still lists a running distro from one read when no stop is pending', async () => {
  wsl.listed = [distro]
  const read = readRunningWslHomeDirsUnlessStopped()
  await vi.advanceTimersByTimeAsync(0)
  expect(await read).toEqual({ homes: [`\\\\wsl.localhost\\${distro}\\home\\me`], confirmed: true })
})

it("does not hold a running distro's paths for another distro's stop", async () => {
  // A link into `distro` died; the watched path is in another distro, which keeps running.
  const other = `Steady${distroId}`
  noteWslDistroMayHaveStopped(distro)
  wsl.listed = [distro, other]
  const path = `\\\\wsl.localhost\\${other}\\home\\me\\.codex\\sessions\\a.jsonl`
  const kept: string[][] = []
  const filtered = filterPathsToRunningWslDistrosAsync([path]).then((paths) => kept.push(paths))
  await vi.advanceTimersByTimeAsync(100)
  expect(kept).toEqual([[path]])
  await vi.advanceTimersByTimeAsync(20_000)
  await filtered
})
