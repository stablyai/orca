// Incident (#53629): resolveHiddenProbeCwd ran mkdirSync + realpathSync + statSync synchronously on
// Electron main on every hidden probe call; under disk pressure on 2026-12-01, fs.realpathSync on
// rate-limit-pty-cwd blocked main for 1.8 s.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as actualFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fsSpies = vi.hoisted(() => ({
  mkdirSync: vi.fn(),
  realpathSync: vi.fn(),
  statSync: vi.fn()
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof actualFs>()
  fsSpies.mkdirSync.mockImplementation((...args: Parameters<typeof actual.mkdirSync>) =>
    actual.mkdirSync(...args)
  )
  fsSpies.realpathSync.mockImplementation((...args: Parameters<typeof actual.realpathSync>) =>
    actual.realpathSync(...args)
  )
  fsSpies.statSync.mockImplementation((...args: Parameters<typeof actual.statSync>) =>
    actual.statSync(...args)
  )
  return {
    ...actual,
    mkdirSync: fsSpies.mkdirSync,
    realpathSync: fsSpies.realpathSync,
    statSync: fsSpies.statSync
  }
})

import { invalidateHiddenProbeCwd, resolveHiddenProbeCwd } from './hidden-probe-cwd'

function resetFsSpies(): void {
  fsSpies.mkdirSync.mockClear()
  fsSpies.realpathSync.mockClear()
  fsSpies.statSync.mockClear()
}

function totalSyncFsCalls(): number {
  return (
    fsSpies.mkdirSync.mock.calls.length +
    fsSpies.realpathSync.mock.calls.length +
    fsSpies.statSync.mock.calls.length
  )
}

describe('hidden-probe-cwd sync fs contract', () => {
  let tempDir: string
  let previousUserDataPath: string | undefined

  beforeEach(() => {
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    tempDir = actualFs.mkdtempSync(join(tmpdir(), 'orca-hidden-probe-cwd-perf-'))
    invalidateHiddenProbeCwd()
    resetFsSpies()
  })

  afterEach(() => {
    invalidateHiddenProbeCwd()
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    actualFs.rmSync(tempDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('performs 0 sync fs calls on warm resolves for a cached root (3 on cold resolve)', () => {
    const root = join(tempDir, 'user-data')

    const first = resolveHiddenProbeCwd({ userDataPath: root })
    expect(fsSpies.mkdirSync).toHaveBeenCalledTimes(1)
    expect(fsSpies.realpathSync).toHaveBeenCalledTimes(1)
    expect(fsSpies.statSync).toHaveBeenCalledTimes(1)
    expect(totalSyncFsCalls()).toBe(3)

    resetFsSpies()
    expect(resolveHiddenProbeCwd({ userDataPath: root })).toBe(first)
    expect(resolveHiddenProbeCwd({ userDataPath: `${root}/` })).toBe(first)
    expect(totalSyncFsCalls()).toBe(0)
  })

  it('caches distinct roots and the tmpdir fallback independently with 0 warm sync fs calls', () => {
    delete process.env.ORCA_USER_DATA_PATH
    const rootA = join(tempDir, 'root-a')
    const rootB = join(tempDir, 'root-b')

    const cwdA = resolveHiddenProbeCwd({ userDataPath: rootA })
    const cwdB = resolveHiddenProbeCwd({ userDataPath: rootB })
    const cwdFallback = resolveHiddenProbeCwd()
    expect(cwdA).not.toBe(cwdB)
    expect(cwdA).not.toBe(cwdFallback)
    expect(cwdB).not.toBe(cwdFallback)
    expect(totalSyncFsCalls()).toBe(9)

    resetFsSpies()
    expect(resolveHiddenProbeCwd({ userDataPath: rootA })).toBe(cwdA)
    expect(resolveHiddenProbeCwd({ userDataPath: rootB })).toBe(cwdB)
    expect(resolveHiddenProbeCwd()).toBe(cwdFallback)
    expect(totalSyncFsCalls()).toBe(0)

    invalidateHiddenProbeCwd({ userDataPath: rootA })
    expect(resolveHiddenProbeCwd({ userDataPath: rootB })).toBe(cwdB)
    expect(totalSyncFsCalls()).toBe(0)
    expect(resolveHiddenProbeCwd({ userDataPath: rootA })).toBe(cwdA)
    expect(totalSyncFsCalls()).toBe(3)
  })
})
