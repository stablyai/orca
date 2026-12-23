import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as WindowsPathExecutableModule from '@orca/process-host/windows-path-executable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const winLookup = vi.hoisted(() => {
  const state: {
    override:
      | null
      | ((
          p: string,
          mod: typeof WindowsPathExecutableModule
        ) => Promise<WindowsPathExecutableModule.WindowsPathExecutableAsyncResult>)
  } = { override: null }
  return state
})

vi.mock('@orca/process-host/windows-path-executable', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowsPathExecutableModule>()
  return {
    ...actual,
    resolveWindowsPathExecutableDetailedAsync: (
      program: string,
      ...rest: [
        NodeJS.ProcessEnv?,
        NodeJS.Platform?,
        ((p: string) => Promise<boolean>)?,
        WindowsPathExecutableModule.WindowsPathExecutableAsyncOptions?
      ]
    ) =>
      winLookup.override
        ? winLookup.override(program, actual)
        : actual.resolveWindowsPathExecutableDetailedAsync(program, ...rest)
  }
})

import { clearWindowsPathExecutableCache } from '@orca/process-host/windows-path-executable'
import { resolveGlobalAndSystemGitConfigRoots } from './local-git-config-signature-files'

const GIT_CONFIG_ENV_KEYS = [
  'GIT_DIR',
  'GIT_COMMON_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_REPLACE_REF_BASE',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM'
] as const

describe.skipIf(process.platform === 'win32')(
  'POSIX git PATH lookup for system config roots',
  () => {
    let root: string
    const knownLocation = { gitDir: '/nonexistent/.git' }

    function makeGit(prefixName: string): string {
      const binDir = join(root, prefixName, 'bin')
      mkdirSync(binDir, { recursive: true })
      writeFileSync(join(binDir, 'git'), '')
      return binDir
    }

    async function prefixConfigRoots(): Promise<string[]> {
      const roots = await resolveGlobalAndSystemGitConfigRoots(root, knownLocation)
      return (roots?.configPaths ?? []).filter(
        (configPath) => configPath.startsWith(root) && configPath.endsWith(join('etc', 'gitconfig'))
      )
    }

    beforeEach(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-git-path-')))
      for (const name of GIT_CONFIG_ENV_KEYS) {
        vi.stubEnv(name, undefined)
      }
      // Every PATH below lives under this fresh root, so the PATH-keyed git lookup never reuses an earlier test's entry.
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    })

    it('skips Git-dir discovery when the caller already located the repository', async () => {
      vi.stubEnv('PATH', makeGit('first'))

      // `root` is not a repository, so only the supplied location can produce roots.
      expect(await resolveGlobalAndSystemGitConfigRoots(root)).toBeNull()
      expect((await resolveGlobalAndSystemGitConfigRoots(root, knownLocation))?.headPath).toBe(
        join(knownLocation.gitDir, 'HEAD')
      )
    })

    it('follows a retargeted git symlink on the next call', async () => {
      const firstBin = makeGit('first')
      const secondBin = makeGit('second')
      const linkDir = join(root, 'links')
      mkdirSync(linkDir)
      symlinkSync(join(firstBin, 'git'), join(linkDir, 'git'))
      vi.stubEnv('PATH', linkDir)
      expect(await prefixConfigRoots()).toEqual([join(root, 'first', 'etc', 'gitconfig')])

      rmSync(join(linkDir, 'git'))
      symlinkSync(join(secondBin, 'git'), join(linkDir, 'git'))

      expect(await prefixConfigRoots()).toEqual([join(root, 'second', 'etc', 'gitconfig')])
    })

    it('rescans on the next call when the remembered binary disappears or PATH changes', async () => {
      const firstBin = makeGit('first')
      const secondBin = makeGit('second')
      vi.stubEnv('PATH', [firstBin, secondBin].join(':'))
      expect(await prefixConfigRoots()).toEqual([join(root, 'first', 'etc', 'gitconfig')])

      rmSync(join(firstBin, 'git'))
      expect(await prefixConfigRoots()).toEqual([join(root, 'second', 'etc', 'gitconfig')])

      writeFileSync(join(firstBin, 'git'), '')
      vi.stubEnv('PATH', firstBin)
      expect(await prefixConfigRoots()).toEqual([join(root, 'first', 'etc', 'gitconfig')])
    })

    it('notices a binary shadowing the remembered one once the lookup expires', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const emptyBin = join(root, 'empty', 'bin')
      mkdirSync(emptyBin, { recursive: true })
      const laterBin = makeGit('later')
      vi.stubEnv('PATH', [emptyBin, laterBin].join(':'))
      expect(await prefixConfigRoots()).toEqual([join(root, 'later', 'etc', 'gitconfig')])

      writeFileSync(join(emptyBin, 'git'), '')
      vi.advanceTimersByTime(29_000)
      expect(await prefixConfigRoots()).toEqual([join(root, 'later', 'etc', 'gitconfig')])

      vi.advanceTimersByTime(2_000)
      expect(await prefixConfigRoots()).toEqual([join(root, 'empty', 'etc', 'gitconfig')])
    })
  }
)

describe('Windows git PATH lookup for system config roots', () => {
  const originalPlatform = process.platform
  afterEach(() => {
    winLookup.override = null
    clearWindowsPathExecutableCache()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    vi.unstubAllEnvs()
  })

  it('returns null conservatively on earlier PATH timeout and signs system config on clean lookup', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    for (const name of [...GIT_CONFIG_ENV_KEYS, 'PROGRAMDATA']) {
      vi.stubEnv(name, undefined)
    }
    const env = { PATH: 'Z:\\Slow;C:\\Program Files\\Git\\cmd', SystemRoot: 'C:\\Windows' }
    const known = { gitDir: 'C:\\repo\\.git' }
    const isGit = (p: string): boolean => p === 'C:\\Program Files\\Git\\cmd\\git.exe'
    const opts = { cache: false, probeTimeoutMs: 25 }

    winLookup.override = (p, m) =>
      m.resolveWindowsPathExecutableDetailedAsync(p, env, 'win32', async (f) => isGit(f), opts)
    expect((await resolveGlobalAndSystemGitConfigRoots('C:\\repo', known))?.configPaths).toContain(
      'C:\\Program Files\\Git\\etc\\gitconfig'
    )

    let releaseHung!: (value: boolean) => void
    const hung = new Promise<boolean>((resolve) => {
      releaseHung = resolve
    })
    winLookup.override = (p, m) =>
      m.resolveWindowsPathExecutableDetailedAsync(
        p,
        env,
        'win32',
        async (f) => (f.startsWith('Z:\\Slow\\') ? hung : isGit(f)),
        opts
      )
    expect(await resolveGlobalAndSystemGitConfigRoots('C:\\repo', known)).toBeNull()
    releaseHung(false)
  })
})
