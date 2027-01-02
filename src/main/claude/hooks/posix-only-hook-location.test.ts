import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localDiskSftp } from '../../agent-hooks/installation/remote/local-disk-sftp.test-fixture'
import { wrapRuntimeHomeHookCommand } from '../../agent-hooks/installation/commands/runtime-home-hook-command'
import { ClaudeHookService } from '../hook-service'
import { isPosixOnlyHook } from './posix-only-hook-location'

describe.skipIf(process.platform === 'win32')('Claude hook command on POSIX-only homes', () => {
  let home = ''
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'claude-posix-hooks-')))
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  const olderLongForms = [false, true].map((posixExecDrain) =>
    wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true, posixExecDrain })
  )

  async function installedCommands(
    claudeDir: string,
    eventName = 'Stop',
    olderForms = olderLongForms
  ): Promise<string[]> {
    const commands = ['/usr/local/bin/mine.sh', ...olderForms]
    writeFileSync(
      join(claudeDir, 'settings.json'),
      JSON.stringify({
        hooks: {
          [eventName]: commands.map((command) => ({ hooks: [{ type: 'command', command }] }))
        }
      })
    )
    const sftp = localDiskSftp({ home })
    const status = await new ClaudeHookService().installRemote(sftp, home, {
      claudeVersion: '2.1.139'
    })
    expect(status.state).toBe('installed')
    const { hooks } = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'))
    return hooks[eventName].flatMap((row: { hooks: { command: string }[] }) =>
      row.hooks.map((hook) => hook.command)
    )
  }

  it('replaces every older long form with one short command that still reaches the script', async () => {
    const claudeDir = join(home, '.claude')
    mkdirSync(claudeDir)

    const [mine, command, ...extra] = await installedCommands(claudeDir)
    expect([mine, extra]).toEqual(['/usr/local/bin/mine.sh', []])
    expect(command).not.toMatch(/OSTYPE|powershell|\.cmd/)

    const script = join(home, '.orca', 'agent-hooks', 'claude-hook.sh')
    writeFileSync(script, 'printf "ran:"; cat', { mode: 0o755 })
    const run = (env: Record<string, string>): string =>
      spawnSync('/bin/sh', ['-c', command], { env, input: 'payload', encoding: 'utf8' }).stdout
    expect(run({ HOME: home, ORCA_PANE_KEY: 'pane' })).toBe('ran:payload')
    expect(run({ HOME: home })).toBe('{}\n')
    expect(run({ ORCA_PANE_KEY: 'pane' })).toBe('{}\n')
  })

  it('replaces an unguarded PostCompact command with one that leaves stdin alone outside Orca', async () => {
    const claudeDir = join(home, '.claude')
    mkdirSync(claudeDir)
    const unguarded =
      'if [ -n "${HOME-}" ] && [ -f "${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -r "${HOME-}/.orca/agent-hooks/claude-hook.sh" ] && [ -x "${HOME-}/.orca/agent-hooks/claude-hook.sh" ]; then ORCA_HOOK_AGENT_PID="${PPID:-}"; export ORCA_HOOK_AGENT_PID; /bin/sh "${HOME-}/.orca/agent-hooks/claude-hook.sh"; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi'

    const [mine, command, ...extra] = await installedCommands(claudeDir, 'PostCompact', [
      ...olderLongForms,
      unguarded
    ])
    expect([mine, extra]).toEqual(['/usr/local/bin/mine.sh', []])

    const script = join(home, '.orca', 'agent-hooks', 'claude-hook.sh')
    writeFileSync(script, 'printf "ran:"; cat', { mode: 0o755 })
    // The trailing cat prints whatever the hook left unread.
    const run = (env: Record<string, string>): string =>
      spawnSync('/bin/sh', ['-c', '/bin/sh -c "$HOOK"; printf "|"; cat'], {
        env: { HOME: home, HOOK: command, ...env },
        input: 'payload',
        encoding: 'utf8'
      }).stdout
    expect(run({})).toBe('|payload')
    expect(run({ ORCA_PANE_KEY: 'pane' })).toBe('ran:payload|')
    expect(run({ ORCA_AGENT_PANE: 'pane' })).toBe('ran:payload|')
    rmSync(script)
    expect(run({ ORCA_PANE_KEY: 'pane' })).toBe('|')
  })

  it('keeps the Windows branch when the config folder links onto a Windows drive', async () => {
    const claudeDir = join(home, 'automount', 'c', 'Users', 'dev', '.claude')
    mkdirSync(claudeDir, { recursive: true })
    symlinkSync(claudeDir, join(home, '.claude'))

    const [mine, command, ...extra] = await installedCommands(claudeDir)
    expect([mine, extra]).toEqual(['/usr/local/bin/mine.sh', []])
    expect(command).toContain('powershell.exe')
  })

  it('treats a local link onto a Windows drive and an unresolvable folder as reachable', async () => {
    const script = join(home, '.orca', 'agent-hooks', 'claude-hook.sh')
    const config = join(home, '.claude', 'settings.json')
    expect(await isPosixOnlyHook('claude', config, script)).toBe(false)

    const drive = join(home, 'c', 'Users', 'dev', '.claude')
    mkdirSync(drive, { recursive: true })
    symlinkSync(drive, join(home, '.claude'))
    expect(await isPosixOnlyHook('claude', config, script)).toBe(false)

    rmSync(join(home, '.claude'))
    mkdirSync(join(home, '.claude'))
    expect(await isPosixOnlyHook('claude', config, script)).toBe(true)
  })
})
