import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  invalidatePersistedWindowsPathCache,
  mergePersistedWindowsPathAsync,
  readPersistedWindowsPathSegmentsAsync
} from './windows-environment-path'
import { pruneOversizedWindowsPathSegments } from './windows-path-prune'
import {
  WINDOWS_PRUNE_NONEXISTENT_THRESHOLD_CHARS,
  normalizeWindowsPathSegmentKey
} from '../../../shared/shell/launch/windows-path-budget'

const { runProcess } = vi.hoisted(() => ({ runProcess: vi.fn() }))

vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('./windows-path-registry-reader', () => ({ readWindowsPathRegistry: () => null }))

describe('pruneOversizedWindowsPathSegments', () => {
  it('skips UNC paths without probing and enforces the timeout budget without mutating results', async () => {
    const unc = '\\\\server\\share\\bin'
    const systemDir = 'C:\\Windows\\System32'
    const fastMissing = 'C:\\Missing\\fast'
    const stalled = 'C:\\Stalled\\slow'
    const checked: string[] = []
    let releaseStalled: ((exists: boolean) => void) | undefined

    const result = await pruneOversizedWindowsPathSegments(
      [unc, systemDir, fastMissing, stalled],
      { SystemRoot: 'C:\\Windows' },
      {
        thresholdChars: 10,
        timeoutMs: 40,
        checkDirectory: (path) => {
          checked.push(path)
          if (path === stalled) {
            return new Promise<boolean>((resolve) => {
              releaseStalled = resolve
            })
          }
          return Promise.resolve(false)
        }
      }
    )

    expect(checked).not.toContain(unc)
    expect(checked).not.toContain(systemDir)
    expect(result.segments).toEqual([unc, systemDir, stalled])
    expect(result.missingKeys.has(normalizeWindowsPathSegmentKey(fastMissing))).toBe(true)
    expect(result.missingKeys.has(normalizeWindowsPathSegmentKey(stalled))).toBe(false)

    releaseStalled?.(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(result.missingKeys.has(normalizeWindowsPathSegmentKey(stalled))).toBe(false)
  })
})

function buildMissingEntries(): string[] {
  const missingEntries: string[] = []
  let len = 0
  let i = 0
  while (len <= WINDOWS_PRUNE_NONEXISTENT_THRESHOLD_CHARS) {
    const entry = join(
      tmpdir(),
      `orca-missing-path-dir-${String(i++).padStart(4, '0')}-${'z'.repeat(50)}`
    )
    missingEntries.push(entry)
    len += entry.length + 1
  }
  return missingEntries
}

describe.runIf(process.platform === 'win32')(
  'readPersistedWindowsPathSegmentsAsync pruning',
  () => {
    const dirs: string[] = []

    afterEach(async () => {
      invalidatePersistedWindowsPathCache()
      vi.clearAllMocks()
      await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
    })

    it('prunes confirmed-missing entries above 24 KiB while keeping system dirs and an existing tail dir', async () => {
      const existingTail = await mkdtemp(join(tmpdir(), 'orca-path-keep-'))
      dirs.push(existingTail)
      const missingEntries = buildMissingEntries()
      const systemDir = 'C:\\Windows\\System32'
      const rawPath = [systemDir, ...missingEntries, existingTail].join(';')
      const userOutput = `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    ${rawPath}\r\n`

      runProcess.mockImplementation(async ({ args }: { args: string[] }) => ({
        code: 0,
        stdout: '',
        stdoutBytes: args[1] === 'HKCU\\Environment' ? Buffer.from(userOutput) : Buffer.alloc(0),
        stderr: '',
        timedOut: false
      }))

      const result = await readPersistedWindowsPathSegmentsAsync({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows' }
      })
      expect(result).toEqual([systemDir, existingTail])
    })

    it('keeps nonexistent entries untouched below the 24 KiB pruning threshold', async () => {
      const missing = join(tmpdir(), 'orca-definitely-missing-short-path-entry')
      const userOutput = `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    ${missing}\r\n`
      runProcess.mockImplementation(async ({ args }: { args: string[] }) => ({
        code: 0,
        stdout: '',
        stdoutBytes: args[1] === 'HKCU\\Environment' ? Buffer.from(userOutput) : Buffer.alloc(0),
        stderr: '',
        timedOut: false
      }))

      const result = await readPersistedWindowsPathSegmentsAsync({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows' }
      })
      expect(result).toEqual([missing])
    })

    it('keeps confirmed-missing entries excluded during merge without dropping unrelated injected dirs', async () => {
      invalidatePersistedWindowsPathCache()
      const existingTail = await mkdtemp(join(tmpdir(), 'orca-path-merge-'))
      dirs.push(existingTail)
      const missingEntries = buildMissingEntries()
      const systemDir = 'C:\\Windows\\System32'
      const injected = 'C:\\Custom\\Injected'
      const userOutput = `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    ${[systemDir, ...missingEntries, existingTail].join(';')}\r\n`

      runProcess.mockImplementation(async ({ args }: { args: string[] }) => ({
        code: 0,
        stdout: '',
        stdoutBytes: args[1] === 'HKCU\\Environment' ? Buffer.from(userOutput) : Buffer.alloc(0),
        stderr: '',
        timedOut: false
      }))

      const env: NodeJS.ProcessEnv = {
        SystemRoot: 'C:\\Windows',
        PATH: [missingEntries[0], injected, existingTail].join(';')
      }
      await mergePersistedWindowsPathAsync(env, {
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows' }
      })

      const merged = env.PATH!.split(';')
      expect(merged).toContain(injected)
      expect(merged).toContain(systemDir)
      expect(merged).toContain(existingTail)
      expect(merged).not.toContain(missingEntries[0])
    })

    it('preserves raw hive reads in registry fallback so a recreated dir survives a later hive failure', async () => {
      invalidatePersistedWindowsPathCache()
      const parent = await mkdtemp(join(tmpdir(), 'orca-path-fallback-'))
      dirs.push(parent)
      const recreatedDir = join(parent, 'recreated')
      const missingEntries = buildMissingEntries()
      const systemDir = 'C:\\Windows\\System32'
      const machineOutput = `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment\r\n    Path    REG_SZ    ${systemDir}\r\n`
      const userOutput = `\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    ${[...missingEntries, recreatedDir].join(';')}\r\n`
      let failUserHive = false

      runProcess.mockImplementation(async ({ args }: { args: string[] }) => {
        if (args[1] === 'HKCU\\Environment') {
          return failUserHive
            ? { code: 1, stdout: '', stdoutBytes: Buffer.alloc(0), stderr: '', timedOut: false }
            : {
                code: 0,
                stdout: '',
                stdoutBytes: Buffer.from(userOutput),
                stderr: '',
                timedOut: false
              }
        }
        return {
          code: 0,
          stdout: '',
          stdoutBytes: Buffer.from(machineOutput),
          stderr: '',
          timedOut: false
        }
      })

      const first = await readPersistedWindowsPathSegmentsAsync()
      expect(first).toEqual([systemDir])

      await mkdir(recreatedDir)
      invalidatePersistedWindowsPathCache()
      failUserHive = true

      const second = await readPersistedWindowsPathSegmentsAsync()
      expect(second).toEqual([systemDir, recreatedDir])
    })
  }
)
