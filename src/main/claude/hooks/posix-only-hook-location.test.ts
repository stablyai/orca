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

  async function installedStopCommands(claudeDir: string): Promise<string[]> {
    const olderForms = [false, true].map((posixExecDrain) =>
      wrapRuntimeHomeHookCommand('claude-hook', { neutralJsonWhenMissing: true, posixExecDrain })
    )
    const commands = ['/usr/local/bin/mine.sh', ...olderForms]
    writeFileSync(
      join(claudeDir, 'settings.json'),
      JSON.stringify({
        hooks: { Stop: commands.map((command) => ({ hooks: [{ type: 'command', command }] })) }
      })
    )
    const sftp = localDiskSftp({ home })
    const status = await new ClaudeHookService().installRemote(sftp, home)
    expect(status.state).toBe('installed')
    const { hooks } = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'))
    return hooks.Stop.flatMap((row: { hooks: { command: string }[] }) =>
      row.hooks.map((hook) => hook.command)
    )
  }

  it('replaces every older long form with one short command that still reaches the script', async () => {
    const claudeDir = join(home, '.claude')
    mkdirSync(claudeDir)

    const [mine, command, ...extra] = await installedStopCommands(claudeDir)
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

  it('keeps the Windows branch when the config folder links onto a Windows drive', async () => {
    const claudeDir = join(home, 'automount', 'c', 'Users', 'dev', '.claude')
    mkdirSync(claudeDir, { recursive: true })
    symlinkSync(claudeDir, join(home, '.claude'))

    const [mine, command, ...extra] = await installedStopCommands(claudeDir)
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
