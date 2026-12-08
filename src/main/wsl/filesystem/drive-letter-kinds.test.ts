import { beforeEach, describe, expect, it, vi } from 'vitest'
import { wslDriveRuntimeAskProjects } from '../../../shared/wsl-move/wsl-drive-runtime-ask'
import { classifyDriveLetters, clearDriveLetterKindsForTest } from './drive-letter-kinds'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))
vi.mock('@orca/process-host/windows-system-binary', () => ({ windowsPowerShellPath: () => 'ps' }))

const OUTPUT = ['D|Fixed|', 'E|Network|\\\\wsl.localhost\\Ubuntu', 'F|Network|', 'G|CDRom|'].join(
  '\r\n'
)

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
  beforeEach(() => clearDriveLetterKindsForTest())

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
})
