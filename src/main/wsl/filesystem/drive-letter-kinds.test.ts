import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon.test-fixture'
import {
  wslDriveRuntimeAskDriveLetters,
  wslDriveRuntimeAskProjects
} from '../../../shared/wsl-move/wsl-drive-runtime-ask'
import {
  classifyDriveLetters,
  clearDriveLetterKindsForTest,
  driveKindsScript
} from './drive-letter-kinds'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))

const OUTPUT = ['D|Fixed|', 'E||\\\\wsl.localhost\\Ubuntu', 'F|Network|', 'G|CDRom|'].join('\r\n')

function askFor(letter: string, shares: Record<string, string | null>): string[] {
  return wslDriveRuntimeAskProjects({
    isWindows: true,
    now: 0,
    settings: { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' } },
    driveShares: shares,
    projects: [
      { id: 'p', displayName: 'p', sourceRepoIds: ['r'], localWindowsRuntimePreference: undefined }
    ],
    repos: [{ id: 'r', path: `${letter}:\\src\\app`, connectionId: null }]
  }).map((ask) => ask.projectId)
}

describe('classifyDriveLetters', () => {
  beforeEach(() => {
    clearDriveLetterKindsForTest()
    setWindowsSecurityForTests(createFakeWindowsSecurity())
  })
  afterEach(() => resetWindowsSecurityLoadForTests())

  it('settles a local disk and a saved mapping without reading a drive, and leaves the rest unknown', async () => {
    const run = vi.fn(async (_script: string) => OUTPUT)
    const kinds = await classifyDriveLetters(['d', 'E', 'F', 'G', 'C'], { run, now: () => 0 })
    expect(kinds).toEqual([
      { letter: 'D', share: null },
      { letter: 'E', share: '\\\\wsl.localhost\\Ubuntu' }
    ])
    // The script asks only the device type and HKCU\Network; C: is never asked.
    expect(run).toHaveBeenCalledTimes(1)
    const script = String(run.mock.calls[0]?.[0])
    expect(script).toContain("@('D','E','F','G')")
    expect(script).toContain('HKCU:\\Network')
    expect(script).not.toMatch(/Get-ChildItem|Test-Path|Resolve-Path|git/i)
  })

  it('writes UTF-8, so a share named outside the console code page is read intact', () => {
    expect(
      driveKindsScript(['L']).startsWith(
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;'
      )
    ).toBe(true)
  })

  it('gives a D: project with no mapping the ask, and one mapped into WSL none', async () => {
    const answers = await classifyDriveLetters(['D', 'E'], {
      run: async () => OUTPUT,
      now: () => 0
    })
    const shares = Object.fromEntries(answers.map((a) => [a.letter, a.share]))
    expect(askFor('D', shares)).toEqual(['p'])
    expect(askFor('E', shares)).toEqual([])
  })

  it('caches answers, so a window focus does not run PowerShell again', async () => {
    const run = vi.fn(async (_script: string) => OUTPUT)
    await classifyDriveLetters(['D'], { run, now: () => 0 })
    await classifyDriveLetters(['D'], { run, now: () => 1000 })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('reads the device type only for a letter with no saved mapping', async () => {
    const run = vi.fn(async (_script: string) => OUTPUT)
    await classifyDriveLetters(['D'], { run, now: () => 0 })
    const script = String(run.mock.calls[0]?.[0])
    expect(script).toContain('if ($r) { "$l||$r" } else {')
    expect(script.indexOf('DriveType')).toBeGreaterThan(script.indexOf('else'))
  })

  it('spawns nothing for a user whose D: repos run on Windows, or while Not now holds', async () => {
    const run = vi.fn(async (_script: string) => OUTPUT)
    const input = {
      isWindows: true,
      now: 0,
      projects: [
        {
          id: 'p',
          displayName: 'p',
          sourceRepoIds: ['r'],
          localWindowsRuntimePreference: undefined
        }
      ],
      repos: [{ id: 'r', path: 'D:\\src\\app', connectionId: null }]
    }
    const windows = { localWindowsRuntimeDefault: { kind: 'windows-host' as const } }
    const snoozed = {
      localWindowsRuntimeDefault: { kind: 'wsl' as const, distro: 'Ubuntu' },
      wslDriveRuntimeAsk: { notNowUntil: 1000 }
    }
    for (const settings of [windows, snoozed]) {
      const letters = wslDriveRuntimeAskDriveLetters({ ...input, settings })
      expect(letters).toEqual([])
      expect(await classifyDriveLetters(letters, { run, now: () => 0 })).toEqual([])
    }
    expect(run).not.toHaveBeenCalled()
  })

  it('remembers a failed run and backs off before trying again', async () => {
    const run = vi.fn(async (_script: string): Promise<string | null> => null)
    expect(await classifyDriveLetters(['D'], { run, now: () => 0 })).toEqual([])
    await classifyDriveLetters(['D'], { run, now: () => 59_000 })
    expect(run).toHaveBeenCalledTimes(1)
    await classifyDriveLetters(['D'], { run, now: () => 61_000 })
    expect(run).toHaveBeenCalledTimes(2)
    // The second failure doubles the wait.
    await classifyDriveLetters(['D'], { run, now: () => 61_000 + 119_000 })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('asks again after Windows gave no answer in time, but not while that lookup hangs', async () => {
    let answer: (shares: (string | null)[]) => void = () => undefined
    const lookup = vi.fn(
      (_letters: string) => new Promise<(string | null)[]>((resolve) => (answer = resolve))
    )
    setWindowsSecurityForTests({ ...createFakeWindowsSecurity(), driveConnectionsAsync: lookup })
    const run = vi.fn(async (_script: string) => 'D|Fixed|\r\nF|Network|')
    const deps = { run, now: () => 0 }

    // Unknown for this check only; the disk beside it is settled.
    expect(await classifyDriveLetters(['D', 'F'], deps)).toEqual([{ letter: 'D', share: null }])
    await classifyDriveLetters(['D', 'F'], deps)
    expect(run).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledTimes(1)

    answer([null])
    await new Promise((resolve) => setImmediate(resolve))
    lookup.mockResolvedValue(['\\\\wsl.localhost\\Ubuntu'])
    expect(await classifyDriveLetters(['F'], deps)).toEqual([
      { letter: 'F', share: '\\\\wsl.localhost\\Ubuntu' }
    ])
  })

  it('names a subst letter from Windows while PowerShell never answers, and during its back-off', async () => {
    const home = '\\\\wsl.localhost\\Ubuntu\\home'
    setWindowsSecurityForTests({
      ...createFakeWindowsSecurity(),
      driveConnectionsAsync: async (letters) =>
        [...letters].map((letter) => (letter === 'S' ? home : letter === 'D' ? 'D:' : ''))
    })
    let stop: (output: null) => void = () => undefined
    const run = vi.fn((_script: string) => new Promise<null>((resolve) => (stop = resolve)))
    const deps = { run, now: () => 0 }

    const withMissing = classifyDriveLetters(['S', 'Z'], deps)
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(await classifyDriveLetters(['S'], deps)).toEqual([{ letter: 'S', share: home }])

    // Killed at its time limit: a letter first seen in the back-off is still named.
    stop(null)
    await withMissing
    expect(await classifyDriveLetters(['D', 'Z'], deps)).toEqual([{ letter: 'D', share: null }])
    expect(run).toHaveBeenCalledTimes(1)
    expect(String(run.mock.calls[0]?.[0])).toContain("@('Z')")
  })

  it('keeps queued calls one run at a time when several wait on the same run', async () => {
    const finishes: ((output: string) => void)[] = []
    const run = vi.fn(
      (_script: string) => new Promise<string | null>((resolve) => finishes.push(resolve))
    )
    const calls = [['D'], ['E'], ['F']].map((letters) =>
      classifyDriveLetters(letters, { run, now: () => 0 })
    )
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    finishes[0]?.('D|Fixed|')
    // E's run starts; F must wait for it rather than start a second run beside it.
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(run).toHaveBeenCalledTimes(2)
    finishes[1]?.('E|Fixed|')
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3))
    finishes[2]?.('F|Fixed|')
    expect((await Promise.all(calls)).flat().map((kind) => kind.letter)).toEqual(['D', 'E', 'F'])
  })

  it('shares one run between concurrent calls', async () => {
    let finish: (output: string) => void = () => undefined
    const run = vi.fn(
      (_script: string) => new Promise<string | null>((resolve) => (finish = resolve))
    )
    const first = classifyDriveLetters(['D'], { run, now: () => 0 })
    const second = classifyDriveLetters(['D'], { run, now: () => 0 })
    // Different letters queue behind the run in flight rather than start a second one beside it.
    const third = classifyDriveLetters(['D', 'E'], { run, now: () => 0 })
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    finish(OUTPUT)
    await Promise.all([first, second])
    // Only E is left for the queued call.
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    expect(String(run.mock.calls[1]?.[0])).toContain("@('E')")
    finish(OUTPUT)
    expect(await third).toEqual([
      { letter: 'D', share: null },
      { letter: 'E', share: '\\\\wsl.localhost\\Ubuntu' }
    ])
  })

  it('asked for answers settled since a time, adds asking together share one run; a later ask runs again', async () => {
    let clock = 100
    let finish: (output: string) => void = () => undefined
    const run = vi.fn(
      (_script: string) => new Promise<string | null>((resolve) => (finish = resolve))
    )
    const deps = { run, now: () => clock }
    const lookups = [1, 2, 3].map(() =>
      classifyDriveLetters(['D'], deps, Number.POSITIVE_INFINITY, 100)
    )
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    clock = 200
    finish(OUTPUT)
    await Promise.all(lookups)
    expect(run).toHaveBeenCalledTimes(1)

    // An add that began after that answer settled wants a newer one: a remap may have happened since.
    const later = classifyDriveLetters(['D'], deps, Number.POSITIVE_INFINITY, 300)
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    finish(OUTPUT)
    await later
  })
})
