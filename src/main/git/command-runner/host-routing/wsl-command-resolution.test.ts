import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHECKPOINT_IDENTITY_GIT_ENV,
  gitOptionalLocksDisabledEnv,
  offlineGitEnv,
  realAncestryGitEnv
} from '../git-environment/git-process-env'
import { resolveGitCommand } from './git-command-resolution'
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

  it('pins real ancestry in WSL even when the host already disables replacement objects', () => {
    stubWin32Wsl()
    vi.stubEnv('GIT_NO_REPLACE_OBJECTS', '1')
    const pinnedEnv = gitOptionalLocksDisabledEnv(
      realAncestryGitEnv(offlineGitEnv(process.env, 'win32'), '\\\\.\\nul')
    )
    const drive = resolveGitCommand(['rev-parse', 'HEAD'], {
      cwd: 'C:\\work\\repo',
      wslDistro: 'Ubuntu',
      env: pinnedEnv
    })
    expect(drive.wslMode).toBe('direct-git')
    expect(drive.args.join(' ')).toContain('GIT_NO_REPLACE_OBJECTS=1')
    const command = resolveGitCommand(
      ['merge-base', '--is-ancestor', 'HEAD^', 'HEAD'],
      {
        cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
        wslDistro: 'Ubuntu',
        env: pinnedEnv
      },
      true,
      true
    )
    expect(command.args.at(-1)).toMatch(/GIT_NO_REPLACE_OBJECTS=\S*1\S* .*merge-base/)

    // Unpinned optional-locks reads must not leak an ambient host setting into the guest.
    const ordinary = resolveGitCommand(['rev-parse', 'HEAD'], {
      cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      wslDistro: 'Ubuntu',
      env: gitOptionalLocksDisabledEnv(process.env)
    })
    expect(ordinary.args.join(' ')).not.toContain('GIT_NO_REPLACE_OBJECTS=')
  })

  it('maps an explicit ancestry-pin empty graft file to /dev/null without leaking host graft settings', () => {
    stubWin32Wsl()
    vi.stubEnv('GIT_GRAFT_FILE', '\\\\.\\nul')
    const ordinary = resolveGitCommand(['rev-parse', 'HEAD'], {
      cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      wslDistro: 'Ubuntu',
      env: gitOptionalLocksDisabledEnv(process.env)
    })
    expect(ordinary.wslMode).toBe('direct-git')
    expect(ordinary.args.join(' ')).not.toContain('GIT_GRAFT_FILE=')

    const read = (graftFile: string) =>
      resolveGitCommand(['rev-parse', 'HEAD'], {
        cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
        wslDistro: 'Ubuntu',
        env: gitOptionalLocksDisabledEnv(
          realAncestryGitEnv(offlineGitEnv(process.env, 'win32'), graftFile)
        )
      })
    const nul = read('\\\\.\\nul')
    expect(nul.wslMode).toBe('direct-git')
    expect(nul.args).toContain('GIT_GRAFT_FILE=/dev/null')
    const hostPath = read('C:\\work\\grafts')
    expect(hostPath.args.join(' ')).not.toContain('GIT_GRAFT_FILE=')
    const shell = resolveCommand(
      'git',
      ['merge-base', '--is-ancestor', 'HEAD^', 'HEAD'],
      '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      'Ubuntu',
      { useWslLoginShell: false, env: realAncestryGitEnv(process.env, '\\\\.\\nul') }
    )
    expect(shell.args.at(-1)).toMatch(/GIT_GRAFT_FILE=\S*\/dev\/null\S* .*merge-base/)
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

  it('forwards checkpoint identity overrides even when the host env already carries the same values', () => {
    stubWin32Wsl()
    for (const [key, value] of Object.entries(CHECKPOINT_IDENTITY_GIT_ENV)) {
      vi.stubEnv(key, value)
    }
    const env = {
      ...process.env,
      ...CHECKPOINT_IDENTITY_GIT_ENV,
      GIT_INDEX_FILE: '/tmp/checkpoint-index'
    }
    const commit = ['commit', '-qm', 'test']

    const writeResolved = resolveGitCommand(
      commit,
      { cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo', wslDistro: 'Ubuntu', env },
      true,
      true
    )
    expect(writeResolved.wslMode).toBe('login-shell')
    const writeScript = writeResolved.args.at(-1) ?? ''
    for (const [key, value] of Object.entries(CHECKPOINT_IDENTITY_GIT_ENV)) {
      expect(writeScript).toContain(`${key}=`)
      expect(writeScript).toContain(value)
    }
    expect(writeScript).toContain('GIT_INDEX_FILE=')
    expect(writeScript.indexOf('GIT_AUTHOR_EMAIL=')).toBeLessThan(writeScript.indexOf('commit'))

    const readEnv = { ...process.env, GIT_AUTHOR_NAME: CHECKPOINT_IDENTITY_GIT_ENV.GIT_AUTHOR_NAME }
    const uncDirect = resolveGitCommand(['ls-files', '-z'], {
      cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      wslDistro: 'Ubuntu',
      env: readEnv
    })
    expect(uncDirect.wslMode).toBe('direct-git')
    expect(uncDirect.args).toContain(
      `GIT_AUTHOR_NAME=${CHECKPOINT_IDENTITY_GIT_ENV.GIT_AUTHOR_NAME}`
    )

    const login = resolveGitCommand(
      commit,
      { cwd: '\\\\wsl.localhost\\Ubuntu\\tmp\\repo', wslDistro: 'Ubuntu', env },
      true,
      true
    )
    expect(login.wslMode).toBe('login-shell')
    const script = login.args.at(-1) ?? ''
    for (const [key, value] of Object.entries(CHECKPOINT_IDENTITY_GIT_ENV)) {
      expect(script).toContain(`${key}=`)
      expect(script).toContain(value)
    }
    expect(script).toContain('GIT_INDEX_FILE=')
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
