import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  BASH_SHELL_LIFECYCLE_INIT,
  BASH_SHELL_LIFECYCLE_EMITTER
} from './bash-shell-lifecycle-integration'
import { getBashStartupCommandPromptBlock } from './pty/shell-startup/posix-shell-startup-command'
import * as pty from 'node-pty'
import { describe, expect, it, vi } from 'vitest'
import { createPtySubprocess } from './daemon/pty-subprocess/pty-subprocess'
import { Session } from './daemon/sessions/session'
import { ManagedShellLifecycle } from './managed-shell-lifecycle'
import {
  createShellLifecycleStateFile,
  releaseShellLifecycleStateFile
} from './managed-shell-lifecycle-state-file'
import { getBashShellReadyRcfileContent } from './providers/local-pty/local-pty-shell-ready-bash-rcfile'

const overlays = [
  'ORCA_CODEX_HOME',
  'ORCA_DATA_ACCOUNT_DATA_HOME',
  'ORCA_OPENCODE_CONFIG_DIR',
  'ORCA_MIMOCODE_CONFIG_DIR',
  'ORCA_OMP_STATUS_EXTENSION',
  'ORCA_AGENT_TEAMS_SHIM_DIR',
  'ORCA_REMOTE_CLI_BIN_DIR'
]

describe.skipIf(process.platform === 'win32')('managed Bash startup lifecycle', () => {
  it('preserves the startup command result across private prompt emission', () => {
    const script = `${BASH_SHELL_LIFECYCLE_INIT}
${BASH_SHELL_LIFECYCLE_EMITTER}
__orca_append_prompt_command() { :; }
codex() { return 7; }
ORCA_POSIX_SHELL_STARTUP_COMMAND=codex
${getBashStartupCommandPromptBlock()}
__orca_run_startup_command
printf 'STARTUP_STATUS:%s\\n' "$?"`
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', script], {
      encoding: 'utf8',
      timeout: 5_000
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('STARTUP_STATUS:7')
  })

  // Real PTY startup and physical exit use bounded native event delivery.
  it.each([false, true])(
    'observes plain bound Bash without public markers (readonly=%s)',
    async (readonlyPrompt) => {
      const home = await mkdtemp(join(tmpdir(), 'orca-bash-private-hooks-'))
      const original = process.env.ORCA_USER_DATA_PATH
      process.env.ORCA_USER_DATA_PATH = join(home, 'data')
      let session: Session | undefined
      let output = ''
      try {
        await writeFile(
          join(home, '.bash_profile'),
          `unset HISTFILE; unset PROMPT_COMMAND; PS0=''; PS1='PLAIN_PROMPT> '\n${readonlyPrompt ? "readonly PROMPT_COMMAND=':'; set -e\n" : ''}`
        )
        const subprocess = await createPtySubprocess({
          sessionId: 'plain-bound-bash',
          cols: 80,
          rows: 24,
          cwd: home,
          shellOverride: '/bin/bash',
          env: {
            HOME: home,
            SHELL: '/bin/bash',
            TERM: 'xterm-256color',
            PATH: '/usr/bin:/bin',
            ORCA_CODEX_ISOLATE: '1'
          },
          envToDelete: overlays
        })
        session = new Session({
          sessionId: 'plain-bound-bash',
          cols: 80,
          rows: 24,
          subprocess,
          shellReadySupported: false
        })
        const current = session
        current.attachClient({
          onData(data) {
            output += data
          },
          onExit() {}
        })
        await vi.waitFor(() => expect(output).toContain('PLAIN_PROMPT> '))
        expect(await current.shellLifecycle.observe('no-children')).toMatchObject({
          phase: readonlyPrompt ? 'unknown' : 'prompt'
        })
        if (readonlyPrompt) {
          expect(output).not.toContain('readonly variable')
          return
        }
        current.write("read -e -r -p 'PLAIN_READ> ' answer\r")
        await vi.waitFor(() => expect(output).toMatch(/PLAIN_READ> $/))
        expect(await current.shellLifecycle.observe('no-children')).toMatchObject({
          phase: 'running'
        })
        const count = output.split('PLAIN_PROMPT> ').length
        current.write('done\r')
        await vi.waitFor(() => expect(output.split('PLAIN_PROMPT> ').length).toBeGreaterThan(count))
        expect(await current.shellLifecycle.observe('no-children')).toMatchObject({
          phase: 'prompt'
        })
        expect(output).not.toContain('\x1b]133;')
        expect(output).not.toContain('orca-shell-lifecycle;')
      } finally {
        try {
          if (session) {
            await session.forceKillAndWaitForExit(3_000)
          }
        } finally {
          session?.dispose()
          if (original === undefined) {
            delete process.env.ORCA_USER_DATA_PATH
          } else {
            process.env.ORCA_USER_DATA_PATH = original
          }
          await rm(home, { recursive: true, force: true })
        }
      }
    },
    15_000
  )

  // Generated legacy dispatch still runs real Bash and awaits its native exit.
  it.each([false, true])(
    'restores a prompt and startup status after a builtin returns (legacy=%s)',
    async (legacy) => {
      const home = await mkdtemp(join(tmpdir(), 'orca-bash-startup-return-'))
      let state: string | undefined
      let proc: pty.IPty | undefined
      let exit: Promise<void> | undefined
      let output = ''
      try {
        state = await createShellLifecycleStateFile()
        if (!state) {
          throw new Error('state fixture unavailable')
        }
        const gate = 'BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1)'
        const wrapper = getBashShellReadyRcfileContent()
        if (!wrapper.includes(gate)) {
          throw new Error('legacy selector unavailable')
        }
        await writeFile(join(home, 'rcfile'), legacy ? wrapper.replaceAll(gate, '0') : wrapper)
        await writeFile(
          join(home, '.bash_profile'),
          "unset HISTFILE; unset PROMPT_COMMAND; PS0=''; PS1='RETURN_PROMPT> '; codex() { builtin read -e -r -p 'STARTUP_WAIT> ' answer; builtin printf 'STARTUP_RETURNED\\n'; return 7; }\n"
        )
        const lifecycle = new ManagedShellLifecycle('startup-return-fixture', state)
        proc = pty.spawn('/bin/bash', ['--noprofile', '--rcfile', join(home, 'rcfile'), '-i'], {
          cols: 80,
          rows: 24,
          cwd: home,
          env: {
            HOME: home,
            SHELL: '/bin/bash',
            TERM: 'xterm-256color',
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            ORCA_SHELL_FEATURES: 'ready',
            ORCA_POSIX_SHELL_STARTUP_COMMAND: 'codex',
            _ORCA_SHELL_LIFECYCLE_BINDING: 'startup-return-fixture',
            _ORCA_SHELL_LIFECYCLE_STATE: state
          }
        })
        exit = new Promise<void>((resolve) => {
          proc!.onExit(() => resolve())
        })
        proc.onData((data) => {
          output += lifecycle.accept(data)
        })
        await vi.waitFor(() => expect(output).toMatch(/STARTUP_WAIT> $/))
        expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'running' })
        proc.write('done\r')
        await vi.waitFor(() => expect(output).toContain('RETURN_PROMPT> '))
        expect(output).toContain('STARTUP_RETURNED')
        expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'prompt' })
      } finally {
        try {
          if (proc) {
            expect(proc.pid).toBeGreaterThan(1)
            proc.kill('SIGKILL')
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error('owned PTY exit timeout')), 3_000)
              exit!.then(() => {
                clearTimeout(timer)
                resolve()
              }, reject)
            })
          }
        } finally {
          await releaseShellLifecycleStateFile(state)
          await rm(home, { recursive: true, force: true })
        }
      }
    },
    10_000
  )
})
