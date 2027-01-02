import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { withHistoryIsolation } from '../../daemon/providers/adapter/daemon-pty-history-isolation'
import { finalizeLocalPtySpawnEnvironment } from '../../providers/local-pty/local-pty-finalize-environment'
import type { LocalPtyLaunchPlan } from '../../providers/local-pty/local-pty-launch-plan'
import { forwardWslHistoryEnv } from './terminal-history'
import { hashWorktreeId } from './terminal-history-id'

const WORKTREE_ID = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'

function createWslLaunchPlan(cwd: string): LocalPtyLaunchPlan {
  return {
    startupAgentRecognition: null,
    defaultCwd: 'C:\\Users\\dev',
    cwd,
    wslInfo: { distro: 'Ubuntu', linuxPath: '/home/dev/app' },
    worktreeWslContext: { distro: 'Ubuntu', treatPosixCwdAsWsl: true },
    preferredWslContext: undefined,
    launchWslContext: { distro: 'Ubuntu', treatPosixCwdAsWsl: true },
    shellPath: 'wsl.exe',
    shellArgs: [],
    effectiveCwd: 'C:\\Users\\dev',
    validationCwd: cwd,
    startupCommandDeliveredInShellArgs: false,
    windowsFallbackAttempts: [],
    shellReadyLaunch: null,
    getFallbackShellReadyConfig: undefined,
    primaryPreLaunchEnv: {},
    isWslShell: true,
    launchWslDistro: 'Ubuntu'
  }
}

describe('WSL terminal history environment forwarding', () => {
  let userDataDir: string
  let expectedHistFile: string

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'orca-wsl-history-env-'))
    installFakeAppEnvironment({ getPath: () => userDataDir })
    expectedHistFile = join(
      userDataDir,
      'terminal-history-wsl',
      'Ubuntu',
      hashWorktreeId(WORKTREE_ID),
      'bash_history'
    )
  })

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true })
  })

  it('keeps the host path and forwards HISTFILE and ORCA_HISTFILE via WSLENV in local-pty', () => {
    const env: Record<string, string> = { WSLENV: 'HISTFILE:OTHER/u' }
    finalizeLocalPtySpawnEnvironment({
      spawn: {
        worktreeId: WORKTREE_ID,
        cwd: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app',
        cols: 80,
        rows: 24,
        historyIsolationEnabled: true
      },
      getOptions: () => ({ isHistoryEnabled: () => true }),
      plan: createWslLaunchPlan('\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'),
      env
    })

    const expectedFlag = process.platform === 'win32' ? '/pu' : '/u'
    expect(env.HISTFILE).toBe(expectedHistFile)
    expect(env.ORCA_HISTFILE).toBe(expectedHistFile)
    const tokens = (env.WSLENV ?? '').split(':')
    expect(tokens).toContain('OTHER/u')
    expect(tokens).toContain(`HISTFILE${expectedFlag}`)
    expect(tokens).toContain(`ORCA_HISTFILE${expectedFlag}`)
    expect(tokens).toContain('fish_history/u')
    expect(tokens).not.toContain('HISTFILE')
  })

  it('keeps the host path and forwards HISTFILE and ORCA_HISTFILE via WSLENV in daemon adapter', () => {
    const isolated = withHistoryIsolation(
      {
        worktreeId: WORKTREE_ID,
        cwd: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app',
        cols: 80,
        rows: 24,
        historyIsolationEnabled: true,
        env: { WSLENV: 'HISTFILE:KEEP/u' }
      },
      'Ubuntu'
    )

    const expectedFlag = process.platform === 'win32' ? '/pu' : '/u'
    expect(isolated.env?.HISTFILE).toBe(expectedHistFile)
    expect(isolated.env?.ORCA_HISTFILE).toBe(expectedHistFile)
    const tokens = (isolated.env?.WSLENV ?? '').split(':')
    expect(tokens).toContain('KEEP/u')
    expect(tokens.filter((t) => t.split('/')[0] === 'HISTFILE')).toEqual([
      `HISTFILE${expectedFlag}`
    ])
    expect(tokens.filter((t) => t.split('/')[0] === 'ORCA_HISTFILE')).toEqual([
      `ORCA_HISTFILE${expectedFlag}`
    ])
    expect(tokens).toContain('fish_history/u')
    expect(tokens).not.toContain('HISTFILE')
  })

  it('replaces stale HISTFILE/u with /pu for Windows host paths on every platform', () => {
    const winHist =
      'C:\\Users\\dev\\AppData\\Roaming\\orca\\terminal-history-wsl\\Ubuntu\\0123456789abcdef\\bash_history'
    const env: Record<string, string | undefined> = {
      HISTFILE: winHist,
      ORCA_HISTFILE: winHist,
      fish_history: 'orca_0123456789abcdef',
      WSLENV: 'HISTFILE/u:ORCA_HISTFILE:KEEP/u'
    }
    forwardWslHistoryEnv(env)

    const tokens = (env.WSLENV ?? '').split(':')
    expect(tokens).toContain('KEEP/u')
    expect(tokens.filter((t) => t.split('/')[0] === 'HISTFILE')).toEqual(['HISTFILE/pu'])
    expect(tokens.filter((t) => t.split('/')[0] === 'ORCA_HISTFILE')).toEqual(['ORCA_HISTFILE/pu'])
    expect(tokens).toContain('fish_history/u')
  })

  it('preserves a caller-supplied POSIX HISTFILE with /u instead of /p and omits ORCA_HISTFILE', () => {
    const isolated = withHistoryIsolation(
      {
        worktreeId: WORKTREE_ID,
        cwd: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app',
        cols: 80,
        rows: 24,
        historyIsolationEnabled: true,
        env: { HISTFILE: '/home/dev/.custom_history', WSLENV: 'HISTFILE/p' }
      },
      'Ubuntu'
    )

    expect(isolated.env?.HISTFILE).toBe('/home/dev/.custom_history')
    expect(isolated.env?.ORCA_HISTFILE).toBeUndefined()
    const tokens = (isolated.env?.WSLENV ?? '').split(':')
    expect(tokens).toContain('HISTFILE/u')
    expect(tokens).not.toContain('HISTFILE/p')
    expect(tokens.some((t) => t.split('/')[0] === 'ORCA_HISTFILE')).toBe(false)
  })

  it.skipIf(process.platform !== 'win32')(
    'translates Windows HISTFILE and ORCA_HISTFILE through real wsl.exe using the distro automount root',
    ({ skip }) => {
      let distro: string
      try {
        distro = execFileSync('wsl.exe', ['--exec', 'sh', '-c', 'printf "%s" "$WSL_DISTRO_NAME"'], {
          encoding: 'utf8',
          timeout: 10_000
        }).trim()
      } catch {
        skip()
        return
      }
      if (!distro) {
        skip()
        return
      }

      const isolated = withHistoryIsolation(
        {
          worktreeId: WORKTREE_ID,
          cwd: `\\\\wsl.localhost\\${distro}\\home\\dev\\app`,
          cols: 80,
          rows: 24,
          historyIsolationEnabled: true,
          env: { WSLENV: '' }
        },
        distro
      )

      const expectedWindowsPath = join(
        userDataDir,
        'terminal-history-wsl',
        distro,
        hashWorktreeId(WORKTREE_ID),
        'bash_history'
      )

      const translated = execFileSync(
        'wsl.exe',
        [
          '-d',
          distro,
          '--exec',
          'sh',
          '-c',
          'dir=$(dirname "$HISTFILE"); test -d "$dir" && printf "%s\\n%s\\n%s" "$HISTFILE" "$ORCA_HISTFILE" "$(wslpath -u "$HISTFILE_WIN")"'
        ],
        {
          encoding: 'utf8',
          timeout: 10_000,
          env: {
            ...process.env,
            ...isolated.env,
            HISTFILE_WIN: expectedWindowsPath,
            WSLENV: `${isolated.env?.WSLENV ?? ''}:HISTFILE_WIN/u`
          }
        }
      ).split('\n')

      expect(translated[0]).toBe(translated[2])
      expect(translated[1]).toBe(translated[2])
    },
    30_000
  )
})
