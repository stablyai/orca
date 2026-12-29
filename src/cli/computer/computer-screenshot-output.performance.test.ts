// Guards STA-28330 (regression from #68624): image-free computer-use CLI results must not run screenshot-folder cleanup I/O.
import type * as Fs from 'node:fs'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputerSnapshotResult } from '../../shared/computer/computer-use-runtime-types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { printResult } from '../output/command-result-output'
import { formatGetAppState } from './computer-format'

const fsOps = vi.hoisted(() => ({ count: 0 }))

vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof Fs>()
  const counted =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      fsOps.count += 1
      return fn(...args)
    }
  return {
    ...actual,
    lstatSync: counted(actual.lstatSync),
    statSync: counted(actual.statSync),
    readdirSync: counted(actual.readdirSync),
    rmSync: counted(actual.rmSync),
    writeFileSync: counted(actual.writeFileSync),
    mkdirSync: counted(actual.mkdirSync),
    chmodSync: counted(actual.chmodSync)
  }
})

const originalTmpDirEnv = process.env.ORCA_COMPUTER_SCREENSHOT_TMPDIR
const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  if (originalTmpDirEnv === undefined) {
    delete process.env.ORCA_COMPUTER_SCREENSHOT_TMPDIR
  } else {
    process.env.ORCA_COMPUTER_SCREENSHOT_TMPDIR = originalTmpDirEnv
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('computer-use CLI screenshot output I/O', () => {
  it('performs zero filesystem calls for image-free results in pretty and JSON modes', () => {
    const now = Date.UTC(2026, 11, 14, 20, 0, 0)
    vi.useFakeTimers()
    vi.setSystemTime(now)

    const dir = mkdtempSync(join(tmpdir(), 'orca-computer-perf-'))
    tempDirs.push(dir)
    process.env.ORCA_COMPUTER_SCREENSHOT_TMPDIR = dir

    const expiredFile = join(dir, 'expired-screenshot.png')
    writeFileSync(expiredFile, 'old')
    const expiredTime = new Date(now - 25 * 60 * 60 * 1000)
    utimesSync(expiredFile, expiredTime, expiredTime)

    vi.spyOn(console, 'log').mockImplementation(() => {})

    const response: RuntimeRpcSuccess<ComputerSnapshotResult> = {
      ok: true,
      id: 'req-skipped',
      _meta: { runtimeId: 'local' },
      result: {
        snapshot: {
          id: 'snap-1',
          app: { name: 'Finder', bundleId: 'com.apple.finder', pid: 42 },
          window: { id: 7, index: 0, title: 'Documents', x: 0, y: 0, width: 800, height: 600 },
          coordinateSpace: 'window',
          treeText: '[1] button "Save"',
          elementCount: 1,
          focusedElementId: null
        },
        screenshot: null,
        screenshotStatus: { state: 'skipped', reason: 'no_screenshot_flag' }
      }
    }

    fsOps.count = 0
    printResult(response, false, formatGetAppState)
    printResult(response, true, formatGetAppState)

    expect(fsOps.count).toBe(0)
    expect(existsSync(expiredFile)).toBe(true)
  })
})
