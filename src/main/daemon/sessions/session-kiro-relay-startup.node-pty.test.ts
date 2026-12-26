import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { buildStartupCommandSubmission } from '../../../shared/shell/launch/startup-command-submission'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { Session } from './session'

const has = (program: string, args: string[]): boolean =>
  process.platform !== 'win32' && spawnSync(program, args).status === 0
const canRelay = has('/bin/zsh', ['--version']) && has('/bin/sh', ['-c', 'command -v script'])

// script(1) under Kiro's title stands in for kiro-cli-term: a plain shell on an inner pty.
const RELAY =
  process.platform === 'darwin'
    ? 'script -q /dev/null /bin/zsh -i'
    : `script -q -c '/bin/zsh -i' /dev/null`
// WAITED arrives well after the prompt probe would have mistaken this editor for the prompt.
const STARTUP_FILE = `if [[ -z "$RELAYED" ]]; then
  export RELAYED=1
  unset ZDOTDIR
  exec -a 'zsh (kiro-cli-term)' ${RELAY}
fi
(sleep 0.7; print WAITED > $TTY) &!
PASS=''; vared -p 'Enter passphrase: ' PASS; print -r -- "RC_GOT:$PASS"
PS1=$'%{\\e]697;StartPrompt\\a%}inner> '
`

it.runIf(canRelay)(
  "starts Kiro at the prompt behind its relay and admits only Kiro's session as the agent",
  async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'orca-kiro-relay-')))
    writeFileSync(join(home, '.zshrc'), STARTUP_FILE)
    const kiro = join(home, 'kiro-cli')
    writeFileSync(kiro, '#!/bin/sh\necho "UP:$1"\nread answer\n', { mode: 0o755 })
    writeFileSync(join(home, 'hook.txt'), 'HOOK_RUNNING\n')
    const command = `${kiro} chat --tui`
    const subprocess = await createPtySubprocess({
      sessionId: 'kiro-relay',
      cols: 80,
      rows: 24,
      cwd: home,
      command,
      shellOverride: '/bin/zsh',
      env: { HOME: home, PATH: process.env.PATH ?? '/usr/bin:/bin', SHELL: '/bin/zsh' },
      envToDelete: ['ZDOTDIR', 'ORCA_ORIG_ZDOTDIR']
    })
    const session = new Session({
      sessionId: 'kiro-relay',
      cols: 80,
      rows: 24,
      subprocess,
      shellReadySupported: true
    })
    let output = ''
    let onOutput = (): void => {}
    const exited = new Promise<void>((resolve) => {
      session.attachClient({
        onData: (data) => {
          output += data
          onOutput()
        },
        onExit: () => resolve()
      })
    })
    const printed = (text: string, from = 0): Promise<void> =>
      new Promise((resolve) => {
        onOutput = () => {
          if (output.includes(text, from)) {
            resolve()
          }
        }
        onOutput()
      })
    try {
      session.writeStartupCommand(
        buildStartupCommandSubmission(command, { bracketedPasteSafe: true })
      )
      await printed('WAITED')
      expect(session.shellState).toBe('pending')
      session.write('hunter2\r')
      await printed('RC_GOT:')
      await printed('UP:chat')
      expect(output).toContain('RC_GOT:hunter2')
      expect(session.shellState).toBe('ready')
      expect(await session.observeForeground()).toMatchObject({
        foregroundKind: 'non-shell',
        processName: 'kiro-cli'
      })

      const beforeExit = output.length
      session.write('\r')
      await printed('inner> ', beforeExit)
      expect(await session.observeForeground()).toMatchObject({ foregroundKind: 'shell' })

      // Printed by the renamed program itself, so its new command line is already visible.
      session.write(`(exec -a 'kiro-cli init' tail -f hook.txt)\r`)
      await printed('HOOK_RUNNING')
      expect(await session.observeForeground()).toMatchObject({ verdict: 'unverifiable' })

      // The inner shell must be gone before its home is removed.
      const beforeInterrupt = output.length
      session.write('\x03')
      await printed('inner> ', beforeInterrupt)
      session.write('exit\r')
      await exited
    } finally {
      await session.forceKillAndWaitForExit(3_000).catch(() => {})
      session.dispose()
      rmSync(home, { recursive: true, force: true })
    }
  },
  20_000
)
