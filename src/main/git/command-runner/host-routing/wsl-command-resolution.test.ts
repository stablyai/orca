import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearWindowsPathExecutableCache,
  resolveWindowsPathExecutableAsync
} from '@orca/process-host/windows-path-executable'
import { offlineGitEnv } from '../git-environment/git-process-env'
import { buildNetworkSshPolicyEnv } from '../git-environment/git-ssh-policy-env'
import {
  invalidateMissingWindowsHostGit,
  resolveGitCommand,
  resolveWindowsHostGitAsync
} from './git-command-resolution'
import {
  invalidateWslLinkedWorktreeGitRouting,
  prepareWslLinkedWorktreeGitRouting
} from './wsl-linked-worktree-git-routing'
import { resolveCommand } from './wsl-command-resolution'

vi.mock('./wsl-git-read-environment', () => ({
  WSL_GIT_READ_ENVIRONMENT_WAIT_MS: 1_500,
  disableWslGitReadEnvironment: () => {},
  getWslGitReadEnvironment: async () => null,
  invalidateWslGitReadEnvironment: () => {},
  isWslGitReadEnvironmentSettled: () => true,
  peekWslGitReadEnvironment: () => ({
    gitPath: '/usr/bin/git',
    home: '/home/tester',
    path: '/usr/bin:/bin'
  })
}))

const originalPlatform = process.platform
const ZERO_PATHSPEC_AND_LOCK_ENV: NodeJS.ProcessEnv = {
  GIT_OPTIONAL_LOCKS: '0',
  GIT_LITERAL_PATHSPECS: '0',
  GIT_GLOB_PATHSPECS: '0',
  GIT_NOGLOB_PATHSPECS: '0',
  GIT_ICASE_PATHSPECS: '0'
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.unstubAllEnvs()
})

function stubWin32Wsl(): void {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.stubEnv('ORCA_INTERNAL_WSL_DISTRO_ALLOWLIST', 'ubuntu')
}

describe('WSL Git pathspec and lock env forwarding', () => {
  it('forwards explicit zero resets across direct-git, login-shell, and non-login-shell without leaking non-zero host env', () => {
    stubWin32Wsl()
    // Even when host env already has `'0'`, forward it so WSL guest profiles exporting `'1'` are overridden.
    for (const key of Object.keys(ZERO_PATHSPEC_AND_LOCK_ENV)) {
      vi.stubEnv(key, '0')
    }
    const zeroEnv = { ...process.env, ...ZERO_PATHSPEC_AND_LOCK_ENV }
    const lsArgs = ['ls-files', '-s', '-z', '--', '.gitattributes', '*/.gitattributes']

    const uncDirect = resolveGitCommand(lsArgs, {
      cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      wslDistro: 'Ubuntu',
      env: zeroEnv
    })
    expect(uncDirect.wslMode).toBe('direct-git')
    expect(uncDirect.args).toEqual(
      expect.arrayContaining([
        'GIT_OPTIONAL_LOCKS=0',
        'GIT_LITERAL_PATHSPECS=0',
        'GIT_GLOB_PATHSPECS=0',
        'GIT_NOGLOB_PATHSPECS=0',
        'GIT_ICASE_PATHSPECS=0'
      ])
    )

    const driveDirect = resolveGitCommand(lsArgs, {
      cwd: 'C:\\work\\repo',
      wslDistro: 'Ubuntu',
      env: zeroEnv
    })
    expect(driveDirect.wslMode).toBe('direct-git')
    const driveScript = driveDirect.args.at(-1) ?? ''
    for (const key of Object.keys(ZERO_PATHSPEC_AND_LOCK_ENV)) {
      expect(driveScript).toContain(`'${key}=0'`)
    }

    const loginResolved = resolveGitCommand(
      lsArgs,
      { cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo', wslDistro: 'Ubuntu', env: zeroEnv },
      true,
      true
    )
    expect(loginResolved.wslMode).toBe('login-shell')
    for (const key of Object.keys(ZERO_PATHSPEC_AND_LOCK_ENV)) {
      expect(loginResolved.args.at(-1)).toContain(`${key}=`)
    }

    const nonLoginResolved = resolveCommand(
      'git',
      lsArgs,
      '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      'Ubuntu',
      { useWslLoginShell: false, env: zeroEnv }
    )
    expect(nonLoginResolved.wslMode).toBe('non-login-shell')
    expect(nonLoginResolved.args.at(-1)).toContain(
      "GIT_OPTIONAL_LOCKS='0' GIT_LITERAL_PATHSPECS='0' GIT_GLOB_PATHSPECS='0' GIT_NOGLOB_PATHSPECS='0' GIT_ICASE_PATHSPECS='0'"
    )

    // Unmodified non-zero Windows host defaults must not leak into WSL on either direct-git or shell routes.
    vi.stubEnv('GIT_OPTIONAL_LOCKS', '1')
    vi.stubEnv('GIT_NOGLOB_PATHSPECS', '1')
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1')
    vi.stubEnv('GIT_INDEX_FILE', 'C:\\Users\\host\\index')
    const inheritedEnv = { ...process.env }

    const inheritedDirect = resolveGitCommand(['ls-files', '-z'], {
      cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      wslDistro: 'Ubuntu',
      env: inheritedEnv
    })
    expect(inheritedDirect.wslMode).toBe('direct-git')
    expect(inheritedDirect.args).not.toContain('GIT_OPTIONAL_LOCKS=1')
    expect(inheritedDirect.args).not.toContain('GIT_NOGLOB_PATHSPECS=1')
    expect(inheritedDirect.args).not.toContain('GIT_LITERAL_PATHSPECS=1')
    expect(inheritedDirect.args).not.toContain('GIT_INDEX_FILE=C:\\Users\\host\\index')

    const inheritedShell = resolveCommand(
      'git',
      ['ls-files', '-z'],
      '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      'Ubuntu',
      { useWslLoginShell: false, env: inheritedEnv }
    )
    const inheritedCmd = inheritedShell.args.at(-1) ?? ''
    expect(inheritedCmd).not.toContain('GIT_OPTIONAL_LOCKS=')
    expect(inheritedCmd).not.toContain('GIT_NOGLOB_PATHSPECS=')
    expect(inheritedCmd).not.toContain('GIT_LITERAL_PATHSPECS=')
    expect(inheritedCmd).not.toContain('GIT_INDEX_FILE=')
  })

  it('pins the offline env in login-shell commands, after profiles run', () => {
    stubWin32Wsl()
    const env = offlineGitEnv({ ...process.env }, 'win32')
    const mergeTree = ['merge-tree', '--write-tree', 'a', 'b']

    const login = resolveGitCommand(
      mergeTree,
      { cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo', wslDistro: 'Ubuntu', env },
      true,
      true
    )

    expect(login.wslMode).toBe('login-shell')
    const script = login.args.at(-1) ?? ''
    // The login wrapper re-quotes the command, so match the pins rather than one quoting.
    expect(script).toMatch(/GIT_NO_LAZY_FETCH=\S*1\S* GIT_ALLOW_PROTOCOL=\S+ /)
    expect(script.indexOf('GIT_NO_LAZY_FETCH=')).toBeLessThan(script.indexOf('merge-tree'))
  })

  it.skipIf(originalPlatform === 'win32')(
    'neutralizes all four WSL guest pathspec exports when running generated shell commands in bash',
    () => {
      const repo = mkdtempSync(path.join(tmpdir(), 'orca-wsl-pathspec-'))
      try {
        execFileSync('git', ['init', '-q'], { cwd: repo })
        writeFileSync(path.join(repo, '.gitattributes'), '*.root filter=lfs\n')
        mkdirSync(path.join(repo, 'a', 'b'), { recursive: true })
        writeFileSync(path.join(repo, 'a', 'b', '.gitattributes'), '*.bin filter=lfs\n')
        execFileSync('git', ['add', '.gitattributes', 'a/b/.gitattributes'], { cwd: repo })
        execFileSync(
          'git',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init'],
          { cwd: repo }
        )

        stubWin32Wsl()
        const uncRepo = `\\\\wsl.localhost\\Ubuntu${repo.replaceAll('/', '\\')}`
        const resetEnv = { ...process.env, ...ZERO_PATHSPEC_AND_LOCK_ENV }

        const lsFilesShellCmd =
          resolveCommand(
            'git',
            ['ls-files', '-s', '-z', '--', '.gitattributes', '*/.gitattributes'],
            uncRepo,
            'Ubuntu',
            { useWslLoginShell: false, env: resetEnv }
          ).args.at(-1) ?? ''

        const magicShellCmd =
          resolveCommand(
            'git',
            ['ls-files', '-z', '--', ':(top,literal)a/b/.gitattributes'],
            uncRepo,
            'Ubuntu',
            { useWslLoginShell: false, env: resetEnv }
          ).args.at(-1) ?? ''

        const lsTreeShellCmd =
          resolveCommand(
            'git',
            ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', '.'],
            uncRepo,
            'Ubuntu',
            {
              useWslLoginShell: false,
              env: resetEnv
            }
          ).args.at(-1) ?? ''

        Object.defineProperty(process, 'platform', { value: originalPlatform })

        // Depth-2 path fails under GIT_GLOB_PATHSPECS=1, GIT_NOGLOB_PATHSPECS=1, and GIT_LITERAL_PATHSPECS=1 without resets.
        for (const guestExport of [
          'GIT_NOGLOB_PATHSPECS=1',
          'GIT_LITERAL_PATHSPECS=1',
          'GIT_GLOB_PATHSPECS=1'
        ]) {
          const out = execFileSync('bash', ['-c', `export ${guestExport}; ${lsFilesShellCmd}`], {
            encoding: 'utf8'
          })
          const found = out
            .split('\0')
            .filter(Boolean)
            .map((record) => record.split('\t')[1])
          expect(found).toEqual(['.gitattributes', 'a/b/.gitattributes'])
        }

        // Magic pathspec fails under GIT_LITERAL_PATHSPECS=1 without resets.
        const magicOut = execFileSync(
          'bash',
          ['-c', `export GIT_LITERAL_PATHSPECS=1; ${magicShellCmd}`],
          { encoding: 'utf8' }
        )
        expect(magicOut.split('\0').filter(Boolean)).toEqual(['a/b/.gitattributes'])

        // ls-tree exits 128 under GIT_ICASE_PATHSPECS=1 or GIT_GLOB_PATHSPECS=1 without resets.
        for (const guestExport of ['GIT_ICASE_PATHSPECS=1', 'GIT_GLOB_PATHSPECS=1']) {
          const out = execFileSync('bash', ['-c', `export ${guestExport}; ${lsTreeShellCmd}`], {
            encoding: 'utf8'
          })
          expect(out.split('\0').filter(Boolean)).toEqual(['.gitattributes', 'a/b/.gitattributes'])
        }
      } finally {
        Object.defineProperty(process, 'platform', { value: originalPlatform })
        rmSync(repo, { recursive: true, force: true })
      }
    }
  )
})

describe('WSL direct-git argv', () => {
  it('never hands wsl.exe --exec an empty argument', () => {
    stubWin32Wsl()
    const resolved = resolveGitCommand(['config', '--get', '--default', '', 'init.defaultBranch'], {
      cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      wslDistro: 'Ubuntu'
    })

    expect(resolved.wslMode).toBe('direct-git')
    expect(resolved.args).not.toContain('')
    expect(resolved.args.at(-1)).toContain("'--default' '' 'init.defaultBranch'")
  })
})

describe('native Windows Git long paths', () => {
  const longPaths = ['-c', 'core.longpaths=true']
  const status = ['-c', 'core.quotePath=false', 'status', '--porcelain=v2']

  it('enables core.longpaths for every native Windows Git worktree command', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })

    expect(resolveCommand('git', status, 'C:\\work\\repo').args).toEqual([...longPaths, ...status])
    expect(resolveCommand('git', ['commit', '-m', 'x'], undefined).args).toEqual([
      ...longPaths,
      'commit',
      '-m',
      'x'
    ])
    // A caller's own setting stays authoritative and is not repeated.
    const explicit = ['--literal-pathspecs', '-c', 'core.longPaths=false', 'add', '--', 'a']
    expect(resolveCommand('git', explicit, 'C:\\work\\repo').args).toEqual(explicit)
    // A command-line origin in config listings would defeat the repo-shared config cache.
    const configList = ['config', '--list', '--show-origin', '-z']
    expect(resolveCommand('git', configList, 'C:\\work\\repo').args).toEqual(configList)
    expect(resolveCommand('gh', ['pr', 'list'], 'C:\\work\\repo').args).toEqual(['pr', 'list'])
  })

  it('leaves WSL and POSIX Git argv unchanged', () => {
    stubWin32Wsl()
    const wsl = resolveGitCommand(status, { cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo' })
    expect(wsl.wsl).not.toBeNull()
    expect(wsl.args.join(' ')).not.toContain('core.longpaths')

    Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(resolveCommand('git', status, '/home/dev/repo').args).toEqual(status)
  })
})

describe('pre-resolved host binary', () => {
  it('uses resolvedBinary for the non-WSL route instead of re-resolving PATH', () => {
    stubWin32Wsl()
    const resolved = resolveCommand(
      'git',
      ['-c', 'core.longpaths=true', 'status'],
      'C:\\work\\repo',
      undefined,
      { resolvedBinary: 'C:\\Custom\\git.exe' }
    )
    expect(resolved.binary).toBe('C:\\Custom\\git.exe')
    expect(resolved.wsl).toBeNull()
  })

  it('resolveWindowsHostGitAsync returns undefined binary when the run routes into WSL', async () => {
    stubWin32Wsl()
    expect(
      (await resolveWindowsHostGitAsync({ cwd: 'C:\\work\\repo', wslDistro: 'Ubuntu' }))
        .resolvedBinary
    ).toBeUndefined()
    expect(
      (await resolveWindowsHostGitAsync({ cwd: '\\\\wsl.localhost\\Ubuntu\\repo' })).resolvedBinary
    ).toBeUndefined()
  })

  it('preserves the linked-worktree host route after cache invalidation', async () => {
    stubWin32Wsl()
    const cwd = 'C:\\work\\linked-preserve'
    const linkedWorktreeFs = {
      stat: async () => ({ isDirectory: () => false, isFile: () => true }),
      readFile: async () => 'gitdir: C:/work/main/.git/worktrees/linked-preserve\n'
    }
    invalidateWslLinkedWorktreeGitRouting(cwd)
    expect(
      await prepareWslLinkedWorktreeGitRouting(cwd, 'Ubuntu', {
        platform: 'win32',
        fileSystem: linkedWorktreeFs
      })
    ).toBe(true)

    const hostGit = await resolveWindowsHostGitAsync({
      cwd,
      wslDistro: 'Ubuntu',
      env: { PATH: 'C:\\CustomGit\\cmd', SystemRoot: 'C:\\Windows' }
    })
    expect(hostGit.usesHostGitForWslLinkedWorktree).toBe(true)

    invalidateWslLinkedWorktreeGitRouting(cwd)
    const resolved = resolveGitCommand(['status'], {
      cwd,
      wslDistro: 'Ubuntu',
      ...hostGit
    })
    expect(resolved.wsl).toBeNull()
    expect(resolved.wslMode).toBeNull()
    expect(resolved.binary).toBe(hostGit.resolvedBinary)
    invalidateWslLinkedWorktreeGitRouting(cwd)
  })

  it('keeps WSL routing when usesHostGitForWslLinkedWorktree is false even after cache populates', async () => {
    stubWin32Wsl()
    const cwd = 'C:\\work\\linked-no-flip'
    const linkedWorktreeFs = {
      stat: async () => ({ isDirectory: () => false, isFile: () => true }),
      readFile: async () => 'gitdir: C:/work/main/.git/worktrees/linked-no-flip\n'
    }
    invalidateWslLinkedWorktreeGitRouting(cwd)
    const hostGit = await resolveWindowsHostGitAsync({ cwd, wslDistro: 'Ubuntu' })
    expect(hostGit.usesHostGitForWslLinkedWorktree).toBe(false)

    expect(
      await prepareWslLinkedWorktreeGitRouting(cwd, 'Ubuntu', {
        platform: 'win32',
        fileSystem: linkedWorktreeFs
      })
    ).toBe(true)

    const resolved = resolveGitCommand(['status'], {
      cwd,
      wslDistro: 'Ubuntu',
      ...hostGit
    })
    expect(resolved.wsl).not.toBeNull()
    invalidateWslLinkedWorktreeGitRouting(cwd)
  })

  it('invalidates the warm host Git cache on Windows host ENOENT while ignoring non-ENOENT and WSL errors', async () => {
    stubWin32Wsl()
    clearWindowsPathExecutableCache()
    const existing = new Set(['C:\\FirstGit\\cmd\\git.exe', 'C:\\SecondGit\\cmd\\git.exe'])
    const isFile = vi.fn(async (p: string) => existing.has(p))
    const env = { PATH: 'C:\\FirstGit\\cmd;C:\\SecondGit\\cmd', SystemRoot: 'C:\\Windows' }
    let now = 1_000

    const first = await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
      cache: true,
      now: () => now
    })
    expect(first).toBe('C:\\FirstGit\\cmd\\git.exe')

    const hostResolved = resolveGitCommand(['status'], {
      cwd: 'C:\\work\\repo',
      env,
      resolvedBinary: first
    })
    const wslResolved = resolveGitCommand(['status'], {
      cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      wslDistro: 'Ubuntu',
      env
    })

    // Non-ENOENT and WSL errors leave the warm host cache entry untouched.
    expect(
      invalidateMissingWindowsHostGit(
        Object.assign(new Error('permission denied'), { code: 'EACCES' }),
        hostResolved,
        env
      )
    ).toBe(false)
    expect(
      invalidateMissingWindowsHostGit(
        Object.assign(new Error('missing'), { code: 'ENOENT' }),
        wslResolved,
        env
      )
    ).toBe(false)

    // Host spawn ENOENT invalidates the stale warm entry so the next lookup immediately recovers.
    existing.delete('C:\\FirstGit\\cmd\\git.exe')
    expect(
      invalidateMissingWindowsHostGit(
        Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
        hostResolved,
        env
      )
    ).toBe(true)

    now += 1_000
    expect(
      await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
    ).toBe('C:\\SecondGit\\cmd\\git.exe')
    clearWindowsPathExecutableCache()
  })

  it('invalidates the warm Windows host Git cache when buildNetworkSshPolicyEnv hits ENOENT', async () => {
    stubWin32Wsl()
    clearWindowsPathExecutableCache()
    const execCapture = await import('../process-capture/exec-file-capture')
    const captureSpy = vi.spyOn(execCapture, 'execFileCapture')
    try {
      const existing = new Set(['C:\\FirstGit\\cmd\\git.exe', 'C:\\SecondGit\\cmd\\git.exe'])
      const isFile = vi.fn(async (p: string) => existing.has(p))
      const env = { PATH: 'C:\\FirstGit\\cmd;C:\\SecondGit\\cmd', SystemRoot: 'C:\\Windows' }
      let now = 1_000
      const first = await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
        cache: true,
        now: () => now
      })
      expect(first).toBe('C:\\FirstGit\\cmd\\git.exe')
      const afterWarm = isFile.mock.calls.length

      // Exit code 1 means core.sshCommand is unset and must keep the warm cache intact.
      captureSpy.mockImplementationOnce(async (_binary, _args, captureOptions) => {
        captureOptions?.onChildTerminated?.()
        throw Object.assign(new Error('not found'), { code: 1 })
      })
      await buildNetworkSshPolicyEnv({ cwd: 'C:\\work\\repo', env }, ['fetch'], {
        resolvedBinary: first,
        usesHostGitForWslLinkedWorktree: false
      })
      expect(
        await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
          cache: true,
          now: () => now
        })
      ).toBe('C:\\FirstGit\\cmd\\git.exe')
      expect(isFile.mock.calls.length).toBe(afterWarm)

      // ENOENT must invalidate the stale binary before rethrowing so the next lookup recovers.
      existing.delete('C:\\FirstGit\\cmd\\git.exe')
      const enoentError = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
      captureSpy.mockImplementationOnce(async (_binary, _args, captureOptions) => {
        captureOptions?.onChildTerminated?.()
        throw enoentError
      })
      await expect(
        buildNetworkSshPolicyEnv({ cwd: 'C:\\work\\repo', env }, ['fetch'], {
          resolvedBinary: first,
          usesHostGitForWslLinkedWorktree: false
        })
      ).rejects.toBe(enoentError)

      now += 1_000
      expect(
        await resolveWindowsPathExecutableAsync('git', env, 'win32', isFile, {
          cache: true,
          now: () => now
        })
      ).toBe('C:\\SecondGit\\cmd\\git.exe')
    } finally {
      captureSpy.mockRestore()
      clearWindowsPathExecutableCache()
    }
  })
})
