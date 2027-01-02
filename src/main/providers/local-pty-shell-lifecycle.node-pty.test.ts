import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LocalPtyProvider } from './local-pty/local-pty-provider'
import { DaemonPtyAdapter } from '../daemon/providers/adapter/daemon-pty-adapter'
import { DegradedDaemonPtyProvider } from '../daemon/providers/routing/degraded-daemon-pty-provider'
import * as pty from 'node-pty'
import { ManagedShellLifecycle } from '../managed-shell-lifecycle'
import {
  createShellLifecycleStateFile,
  releaseShellLifecycleStateFile
} from '../managed-shell-lifecycle-state-file'
import { getBashShellReadyRcfileContent } from './local-pty/local-pty-shell-ready-bash-rcfile'

vi.mock('electron', () => ({ app: { getPath: () => process.env.ORCA_USER_DATA_PATH } }))

describe.skipIf(process.platform === 'win32')('direct local Bash lifecycle', () => {
  // Real PTY startup and descendant shutdown have bounded process-host waits.
  it.each([false, true])(
    'fences the live PTY through degraded=%s without exposing its binding',
    async (degraded) => {
      const home = mkdtempSync(join(tmpdir(), 'orca-direct-lifecycle-'))
      const original = process.env.ORCA_USER_DATA_PATH
      process.env.ORCA_USER_DATA_PATH = join(home, 'orca-data')
      let output = ''
      const fallback = new LocalPtyProvider({
        getDefaultShell: () => '/bin/bash',
        onData: (_id, data) => {
          output += data
        }
      })
      const unavailable = new DaemonPtyAdapter({
        socketPath: join(home, 'absent.sock'),
        tokenPath: join(home, 'absent.token')
      })
      const provider = degraded
        ? new DegradedDaemonPtyProvider({ current: unavailable, legacy: [], fallback })
        : fallback
      let id: string | undefined
      try {
        writeFileSync(join(home, '.bash_profile'), "unset HISTFILE; PS1='DIRECT_PROMPT> '\n")
        const spawned = await provider.spawn({
          cols: 80,
          rows: 24,
          cwd: home,
          command: ':',
          commandDelivery: 'provider',
          env: { HOME: home, SHELL: '/bin/bash', TERM: 'xterm-256color' }
        })
        id = spawned.id
        const inspect = () =>
          provider.inspectProcess(spawned.id, {
            expectedIncarnationId: spawned.incarnationId,
            includeShellLifecycle: true,
            scanChildProcesses: true
          })
        await vi.waitFor(() => expect(output).toContain('DIRECT_PROMPT> '))
        // The first process scan can straddle the startup command and require a fresh sample.
        await vi.waitFor(
          async () => expect((await inspect()).shellLifecycle).toMatchObject({ phase: 'prompt' }),
          { timeout: 3000 }
        )
        provider.write(spawned.id, "read -e -r -p 'DIRECT_READ> ' answer\r")
        await vi.waitFor(() => expect(output).toMatch(/DIRECT_READ> $/))
        expect((await inspect()).shellLifecycle).toMatchObject({ phase: 'running' })
        const mismatch = await provider.inspectProcess(spawned.id, {
          expectedIncarnationId: 'retired',
          includeShellLifecycle: true
        })
        expect(mismatch.shellLifecycle).toMatchObject({
          phase: 'unknown',
          confidence: 'none',
          reason: 'incarnation-mismatch'
        })
        const before = output.split('DIRECT_PROMPT> ').length
        provider.write(spawned.id, 'done\r')
        await vi.waitFor(() =>
          expect(output.split('DIRECT_PROMPT> ').length).toBeGreaterThan(before)
        )
        await vi.waitFor(async () =>
          expect((await inspect()).shellLifecycle).toMatchObject({ phase: 'prompt' })
        )
        expect(output).not.toContain('orca-shell-lifecycle;')
      } finally {
        try {
          if (id) {
            await provider.shutdown(id, { immediate: true })
          }
        } finally {
          if (provider instanceof DegradedDaemonPtyProvider) {
            provider.disposeProviderOnly()
          }
          unavailable.dispose()
          if (original === undefined) {
            delete process.env.ORCA_USER_DATA_PATH
          } else {
            process.env.ORCA_USER_DATA_PATH = original
          }
          rmSync(home, { recursive: true, force: true })
        }
      }
    },
    15_000
  )

  // Native PTY startup and shutdown need a bounded timeout for OS event delivery.
  it.each(['', 'set -x'])(
    'keeps a legacy startup builtin running and private (%s)',
    async (profileOptions) => {
      const home = mkdtempSync(join(tmpdir(), 'orca-legacy-startup-'))
      let state: string | undefined
      let proc: pty.IPty | undefined
      let exited: Promise<void> | undefined
      try {
        state = await createShellLifecycleStateFile()
        if (!state) {
          throw new Error('state fixture not allocated')
        }
        const gate = 'BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1)'
        const wrapper = getBashShellReadyRcfileContent()
        if (!wrapper.includes(gate)) {
          throw new Error('legacy fixture selector unavailable')
        }
        writeFileSync(join(home, 'rcfile'), wrapper.replaceAll(gate, '0'))
        writeFileSync(
          join(home, '.bash_profile'),
          `${profileOptions}\nunset HISTFILE; unset PROMPT_COMMAND; codex() { builtin read -e -r -p 'ACTIVE_STARTUP> ' answer; }\n`
        )
        const lifecycle = new ManagedShellLifecycle('legacy-fixture', state)
        const child = pty.spawn(
          '/bin/bash',
          ['--noprofile', '--rcfile', join(home, 'rcfile'), '-i'],
          {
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
              _ORCA_SHELL_LIFECYCLE_BINDING: 'legacy-fixture',
              _ORCA_SHELL_LIFECYCLE_STATE: state
            }
          }
        )
        proc = child
        exited = new Promise<void>((resolve) => {
          child.onExit(() => resolve())
        })
        let output = ''
        child.onData((data) => {
          output += lifecycle.accept(data)
        })
        await vi.waitFor(() => expect(output).toContain('ACTIVE_STARTUP> '), { timeout: 5_000 })
        expect(await lifecycle.observe('no-children')).toMatchObject({ phase: 'running' })
        expect(output).not.toContain('legacy-fixture')
      } finally {
        try {
          if (proc) {
            proc.kill('SIGKILL')
            let timeout: ReturnType<typeof setTimeout> | undefined
            try {
              await Promise.race([
                exited,
                new Promise<never>((_, reject) => {
                  timeout = setTimeout(() => reject(new Error('PTY exit timed out')), 3_000)
                })
              ])
            } finally {
              clearTimeout(timeout)
            }
          }
        } finally {
          await releaseShellLifecycleStateFile(state)
          rmSync(home, { recursive: true, force: true })
        }
      }
    },
    10_000
  )
})
