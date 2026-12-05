import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as fsPromises from 'node:fs/promises'
import type * as os from 'node:os'

const { executables, hungDirs, hungChecks, hang, releaseHung } = vi.hoisted(() => {
  const waiting: (() => void)[] = []
  const hungChecks: string[] = []
  return {
    executables: new Set<string>(),
    hungDirs: new Set<string>(),
    hungChecks,
    hang: () => new Promise<void>((resolve) => waiting.push(resolve)),
    // The mount answers again: every hung check goes on as a normal one.
    releaseHung: () => waiting.splice(0).forEach((release) => release())
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return {
    ...actual,
    access: async (path: string) => {
      if ([...hungDirs].some((dir) => path.startsWith(`${dir}/`))) {
        // A PATH entry on an unresponsive mount: the check does not settle until released.
        hungChecks.push(path)
        await hang()
      }
      if (!executables.has(path)) {
        throw Object.assign(new Error(`EACCES ${path}`), { code: 'EACCES' })
      }
    },
    stat: async () => ({ isFile: () => true })
  }
})

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof os>()),
  homedir: () => '/Users/jin'
}))

import {
  POSIX_PANE_SHELL_RESOLVE_TIMEOUT_MS,
  resolvePosixPaneShellPath,
  resolvePosixPaneShellPathForSpawn
} from './posix-pwsh'

const FINDER_LAUNCH_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

describe('resolvePosixPaneShellPath', () => {
  let originalPlatform: PropertyDescriptor | undefined

  function onPlatform(platform: NodeJS.Platform): void {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  }

  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    releaseHung()
    executables.clear()
    hungDirs.clear()
    hungChecks.length = 0
    onPlatform('darwin')
  })

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it('takes pwsh from the spawn PATH in execvp order', async () => {
    executables.add('/custom/bin/pwsh').add('/opt/homebrew/bin/pwsh')

    expect(await resolvePosixPaneShellPath('pwsh', '/usr/bin:/custom/bin')).toBe('/custom/bin/pwsh')
  })

  it.each(['tools:/custom/bin', ':/custom/bin', '/usr/bin::/custom/bin'])(
    'never resolves into the cwd through a relative or empty PATH entry in %s',
    async (spawnPath) => {
      executables.add('tools/pwsh').add('pwsh').add(`${process.cwd()}/pwsh`)
      executables.add('/custom/bin/pwsh')

      expect(await resolvePosixPaneShellPath('pwsh', spawnPath)).toBe('/custom/bin/pwsh')
    }
  )

  it.each([
    ['Homebrew on Apple silicon', '/opt/homebrew/bin/pwsh'],
    ['Homebrew on Intel or the Microsoft .pkg link', '/usr/local/bin/pwsh'],
    ['the Microsoft .pkg payload', '/usr/local/microsoft/powershell/7/pwsh'],
    ['MacPorts', '/opt/local/bin/pwsh'],
    ['a dotnet global tool', '/Users/jin/.dotnet/tools/pwsh']
  ])('finds pwsh from %s when a Finder launch PATH lacks it', async (_source, installed) => {
    executables.add(installed)

    expect(await resolvePosixPaneShellPath('pwsh', FINDER_LAUNCH_PATH)).toBe(installed)
  })

  it('prefers Homebrew when both Homebrew and the .pkg payload exist', async () => {
    executables.add('/usr/local/microsoft/powershell/7/pwsh').add('/opt/homebrew/bin/pwsh')

    expect(await resolvePosixPaneShellPath('pwsh', FINDER_LAUNCH_PATH)).toBe(
      '/opt/homebrew/bin/pwsh'
    )
  })

  it.each(['/opt/microsoft/powershell/7/pwsh', '/snap/bin/pwsh', '/Users/jin/.linuxbrew/bin/pwsh'])(
    'finds %s on Linux',
    async (installed) => {
      onPlatform('linux')
      executables.add(installed)

      expect(await resolvePosixPaneShellPath('pwsh', '/bin')).toBe(installed)
    }
  )

  it.each([
    ['darwin', '/opt/homebrew/bin/pwsh-preview'],
    ['darwin', '/usr/local/microsoft/powershell/7-preview/pwsh'],
    ['linux', '/opt/microsoft/powershell/7-preview/pwsh'],
    ['linux', '/snap/bin/pwsh-preview']
  ] as const)('finds pwsh-preview on %s at %s', async (platform, installed) => {
    onPlatform(platform)
    executables.add('/opt/homebrew/bin/pwsh').add('/usr/bin/pwsh').add(installed)

    expect(await resolvePosixPaneShellPath('pwsh-preview', '/bin')).toBe(installed)
  })

  it('keeps the bare name for the spawn fallback when no install exists', async () => {
    expect(await resolvePosixPaneShellPath('pwsh', FINDER_LAUNCH_PATH)).toBe('pwsh')
  })

  it('leaves other shells, explicit paths and Windows untouched', async () => {
    executables.add('/opt/homebrew/bin/pwsh').add('/usr/bin/fish')

    expect(await resolvePosixPaneShellPath('fish', '/usr/bin')).toBe('fish')
    expect(await resolvePosixPaneShellPath('/usr/local/bin/pwsh', '/opt/homebrew/bin')).toBe(
      '/usr/local/bin/pwsh'
    )
    onPlatform('win32')
    expect(await resolvePosixPaneShellPath('pwsh', '/opt/homebrew/bin')).toBe('pwsh')
  })

  it('gives a pane spawn the bare name when a PATH entry hangs, so creation goes on', async () => {
    vi.useFakeTimers()
    try {
      hungDirs.add('/Volumes/stale')
      executables.add('/usr/local/bin/pwsh')
      const resolved = resolvePosixPaneShellPathForSpawn('pwsh', '/Volumes/stale:/usr/local/bin')

      await vi.advanceTimersByTimeAsync(POSIX_PANE_SHELL_RESOLVE_TIMEOUT_MS)

      await expect(resolved).resolves.toBe('pwsh')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps one lookup outstanding while a PATH entry hangs, however many panes start', async () => {
    vi.useFakeTimers()
    try {
      hungDirs.add('/Volumes/stale')
      const spawnPath = '/Volumes/stale:/usr/local/bin'
      const spawns = [
        resolvePosixPaneShellPathForSpawn('pwsh', spawnPath),
        resolvePosixPaneShellPathForSpawn('pwsh', spawnPath),
        resolvePosixPaneShellPathForSpawn('pwsh', '/Volumes/stale:/opt/bin')
      ]

      await vi.advanceTimersByTimeAsync(POSIX_PANE_SHELL_RESOLVE_TIMEOUT_MS)

      await expect(Promise.all(spawns)).resolves.toEqual(['pwsh', 'pwsh', 'pwsh'])
      expect(hungChecks).toEqual(['/Volumes/stale/pwsh'])
    } finally {
      vi.useRealTimers()
    }
    // Once the mount answers, the next spawn looks pwsh up again.
    hungDirs.clear()
    releaseHung()
    executables.add('/usr/local/bin/pwsh')
    expect(await resolvePosixPaneShellPathForSpawn('pwsh', '/Volumes/stale:/usr/local/bin')).toBe(
      '/usr/local/bin/pwsh'
    )
  })

  it('starts no lookup for a spawn that stopped waiting before its turn', async () => {
    vi.useFakeTimers()
    try {
      hungDirs.add('/Volumes/stale').add('/Volumes/other')
      const spawns = [
        resolvePosixPaneShellPathForSpawn('pwsh', '/Volumes/stale'),
        resolvePosixPaneShellPathForSpawn('pwsh', '/Volumes/other')
      ]

      await vi.advanceTimersByTimeAsync(POSIX_PANE_SHELL_RESOLVE_TIMEOUT_MS)

      await expect(Promise.all(spawns)).resolves.toEqual(['pwsh', 'pwsh'])
    } finally {
      vi.useRealTimers()
    }
    // The first mount answers; the second spawn gave up, so its mount is never touched.
    hungDirs.delete('/Volumes/stale')
    releaseHung()
    executables.add('/usr/local/bin/pwsh')
    expect(await resolvePosixPaneShellPathForSpawn('pwsh', '/usr/local/bin')).toBe(
      '/usr/local/bin/pwsh'
    )
    expect(hungChecks).toEqual(['/Volumes/stale/pwsh'])
  })
})
