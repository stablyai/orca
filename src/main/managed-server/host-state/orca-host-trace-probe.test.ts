import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { isFreshHostServerLaunch } from '../../agent-hooks/installation/orca-root-trace'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { orcadLaunchCommand } from '../install/orcad-remote-launch'
import { isCleanOrcaHostTraceAnswer, orcaHostTraceProbeCommand } from './orca-host-trace-probe'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

function probe(prepare: (home: string) => void, env: Record<string, string> = {}): boolean {
  const home = mkdtempSync(join(tmpdir(), 'orca-host-trace-'))
  homes.push(home)
  prepare(home)
  const output = execFileSync('/bin/sh', ['-c', orcaHostTraceProbeCommand()], {
    env: { HOME: home, PATH: '/usr/bin:/bin', ...env },
    encoding: 'utf8'
  })
  return isCleanOrcaHostTraceAnswer(output)
}

it.skipIf(process.platform === 'win32')(
  'calls a host new to Orca only when no Orca folder of any kind exists there',
  () => {
    expect(probe(() => {})).toBe(true)
    expect(probe((home) => mkdirSync(join(home, '.claude')))).toBe(true)
    for (const folder of [
      '.orca',
      '.orca-remote',
      '.config/orca',
      '.config/Orca',
      '.config/orca-dev',
      '.config/orca-dev-wt',
      '.local/share/orca',
      'Library/Application Support/Orca'
    ]) {
      // Empty still counts: only an Orca made it.
      expect(probe((home) => mkdirSync(join(home, folder), { recursive: true }))).toBe(false)
    }
    expect(probe((home) => symlinkSync(join(home, 'gone'), join(home, '.orca')))).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'finds an Orca folder under a moved config or data home',
  () => {
    for (const [name, folder] of [
      ['XDG_CONFIG_HOME', 'orca'],
      ['XDG_DATA_HOME', 'Orca']
    ]) {
      const home = mkdtempSync(join(tmpdir(), 'orca-host-trace-'))
      homes.push(home)
      mkdirSync(join(home, 'moved', folder), { recursive: true })
      const output = execFileSync('/bin/sh', ['-c', orcaHostTraceProbeCommand()], {
        env: { HOME: home, PATH: '/usr/bin:/bin', [name]: join(home, 'moved') },
        encoding: 'utf8'
      })
      expect(isCleanOrcaHostTraceAnswer(output)).toBe(false)
    }
  }
)

it('treats every answer but the exact clean one as not new', () => {
  expect(isCleanOrcaHostTraceAnswer('orca-trace:absent\n')).toBe(true)
  for (const answer of [
    '',
    'orca-trace:present',
    'orca-trace:unknown',
    'motd\norca-trace:absent'
  ]) {
    expect(isCleanOrcaHostTraceAnswer(answer)).toBe(false)
  }
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'answers unknown, never clean, when it cannot look inside a folder',
  () => {
    // The second and third lock a grandparent, which hides the Orca folder's own parent too.
    for (const [lockedFolder, orcaFolder] of [
      ['.config', '.config/orca'],
      ['.local', '.local/share/Orca'],
      ['Library', 'Library/Application Support/Orca']
    ]) {
      const lock = (home: string): void => {
        mkdirSync(join(home, orcaFolder), { recursive: true })
        chmodSync(join(home, lockedFolder), 0o000)
      }
      try {
        expect(probe(lock)).toBe(false)
      } finally {
        chmodSync(join(homes.at(-1) ?? '', lockedFolder), 0o700)
      }
    }
    expect(probe(() => {}, { XDG_DATA_HOME: '/nonexistent/orca-host-trace' })).toBe(false)
  }
)

it('takes the fresh-host mark only in a server a desktop launched, on a build that asks', () => {
  const managed = {
    ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: '/home/u/.orca-remote/activation',
    ORCA_USER_DATA: join('/home/u', '.orca')
  }
  const marked = { ...managed, ORCA_AGENT_HOOK_FRESH_HOST: '1' }
  expect(isFreshHostServerLaunch(marked, true, '/home/u')).toBe(true)
  expect(isFreshHostServerLaunch(marked, false, '/home/u')).toBe(false)
  expect(isFreshHostServerLaunch({ ...marked, ORCA_USER_DATA: '/srv/orca' }, true, '/home/u')).toBe(
    false
  )
  expect(
    isFreshHostServerLaunch(
      { ORCA_AGENT_HOOK_FRESH_HOST: '1', ORCA_USER_DATA: managed.ORCA_USER_DATA },
      true,
      '/home/u'
    )
  ).toBe(false)
  expect(
    isFreshHostServerLaunch({ ...managed, ORCA_AGENT_HOOK_FRESH_HOST: 'true' }, true, '/home/u')
  ).toBe(false)
  expect(isFreshHostServerLaunch(managed, true, '/home/u')).toBe(false)
})

it('passes the mark to the server launch only when the deploy proved the host new', () => {
  const spec = {
    remoteInstallDir: '/home/u/.orca-remote/orcad-1',
    nodePath: 'node',
    fullVersion: '1',
    userDataDir: '/home/u/.orca',
    bindHost: '127.0.0.1',
    port: 1,
    activationRoot: '/home/u/.orca-remote/activation'
  }
  const host = getRemoteHostPlatform('linux-x64')
  expect(orcadLaunchCommand(host, spec)).not.toContain('ORCA_AGENT_HOOK_FRESH_HOST')
  expect(orcadLaunchCommand(host, { ...spec, agentHookFreshHost: true })).toContain(
    "ORCA_AGENT_HOOK_FRESH_HOST='1'"
  )
})
