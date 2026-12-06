import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { Session } from '../sessions/session'
import { inspectTerminalHostProcess } from './terminal-host-process-inspection'

describe.skipIf(process.platform === 'win32')('lifecycle inspection final fences', () => {
  // Real shell startup and physical exit need bounded native event delivery.
  it.each(['replacement', 'input', 'output', 'cancel'] as const)(
    'does not publish stale sibling proof after %s during the lifecycle read',
    async (change) => {
      const home = await mkdtemp(join(tmpdir(), 'orca-inspection-race-'))
      const original = process.env.ORCA_USER_DATA_PATH
      process.env.ORCA_USER_DATA_PATH = join(home, 'data')
      let session: Session | undefined
      let release = () => {}
      try {
        await writeFile(
          join(home, '.bash_profile'),
          "unset HISTFILE; unset PROMPT_COMMAND; PS0=''; PS1='RACE_PROMPT> '\n"
        )
        const subprocess = await createPtySubprocess({
          sessionId: 'inspection-race',
          cols: 80,
          rows: 24,
          cwd: home,
          shellOverride: '/bin/bash',
          command: ':',
          env: { HOME: home, SHELL: '/bin/bash', TERM: 'xterm-256color', PATH: '/usr/bin:/bin' }
        })
        const onData = subprocess.onData
        let deliverOutput: (data: string) => void = () => {
          throw new Error('output listener not registered')
        }
        subprocess.onData = (listener) => {
          deliverOutput = listener
          onData(listener)
        }
        session = new Session({
          sessionId: 'inspection-race',
          cols: 80,
          rows: 24,
          subprocess,
          shellReadySupported: true
        })
        const active = session
        let current: Session | undefined = active
        let output = ''
        active.attachClient({
          onData(data) {
            output += data
          },
          onExit() {}
        })
        await vi.waitFor(() => expect(output).toContain('RACE_PROMPT> '))
        const observe = active.shellLifecycle.observe.bind(active.shellLifecycle)
        let entered = false
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        vi.spyOn(active.shellLifecycle, 'observe').mockImplementation(async (...args) => {
          entered = true
          await gate
          return observe(...args)
        })
        const abort = new AbortController()
        const pending = inspectTerminalHostProcess({
          sessionId: active.sessionId,
          session: active,
          currentSession: () => current,
          expectedIncarnationId: active.incarnationId,
          authorityGeneration: 'race-host',
          nextObservationEpoch: () => 1,
          includeShellLifecycle: true,
          signal: abort.signal
        })
        await vi.waitFor(() => expect(entered).toBe(true), { timeout: 5_000 })
        if (change === 'replacement') {
          current = undefined
        }
        if (change === 'output') {
          deliverOutput('BACKGROUND_OUTPUT\r\n')
        }
        if (change === 'input') {
          active.write("read -e -r -p 'RACE_READ> ' answer\r")
        }
        if (change === 'cancel') {
          abort.abort(new Error('review-cancelled'))
        }
        release()
        if (change === 'cancel') {
          await expect(pending).rejects.toThrow('review-cancelled')
        } else {
          const result = await pending
          expect(result.shellLifecycle).toMatchObject({ phase: 'unknown' })
          expect(result.foregroundProcessEvidence?.verdict).toBe('unverifiable')
          expect(result.childProcessEvidence).toBe('unverifiable')
          expect(result.hasChildProcesses).toBe(true)
          expect(result.idleShellProven).toBeUndefined()
          expect(result.foregroundProcess).toBeNull()
        }
      } finally {
        release()
        vi.restoreAllMocks()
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
})
