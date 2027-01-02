import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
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

  it('maps an explicit ancestry-pin empty graft file to /dev/null and unsets guest repo overrides', () => {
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
    const loginShell = resolveCommand(
      'git',
      ['merge-base', '--is-ancestor', 'HEAD^', 'HEAD'],
      '\\\\wsl.localhost\\Ubuntu\\tmp\\repo',
      'Ubuntu',
      { useWslLoginShell: true, env: realAncestryGitEnv(process.env, '\\\\.\\nul') }
    )
    expect(loginShell.wslMode).toBe('login-shell')
    const loginScript = loginShell.args.at(-1) ?? ''
    expect(loginScript).toMatch(/GIT_GRAFT_FILE=\S*\/dev\/null\S* .*merge-base/)
    for (const key of [
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_COMMON_DIR',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      'GIT_SHALLOW_FILE'
    ]) {
      expect(loginScript).toContain(`-u ${key}`)
    }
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
})
