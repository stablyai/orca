/** A program that ends while no client is attached (main's re-attach queued after a restart) must
 *  still hand its exit code and final screen to the reap, so the daemon can deliver them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalHost } from '../terminal-host'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import type { UnattachedProgramExit } from '../../sessions/program-sessions'

vi.mock('../../../pty/process-retirement/pty-descendant-termination', () => ({
  killWithDescendantSweep: vi.fn(async () => {})
}))

const PROGRAM = {
  file: '/opt/orca/orca-provider-exec',
  args: ['--exec-exact', '--', '/usr/bin/program']
}

describe('TerminalHost program exit with no attached client', () => {
  let emitData: (data: string) => void
  let exitProgram: (code: number) => void
  let reaped: { sessionId: string; programExit?: UnattachedProgramExit }[]
  let host: TerminalHost

  beforeEach(() => {
    emitData = () => {}
    exitProgram = () => {}
    reaped = []
    host = new TerminalHost({
      spawnSubprocess: () =>
        ({
          pid: 99999,
          getForegroundProcess: () => null,
          write: vi.fn(),
          resize: vi.fn(),
          kill: vi.fn(() => exitProgram(0)),
          terminateOwnedTree: () => 'unavailable',
          forceKill: vi.fn(() => exitProgram(137)),
          signal: vi.fn(),
          onData: (cb: (data: string) => void) => {
            emitData = cb
          },
          onExit: (cb: (code: number) => void) => {
            exitProgram = cb
          },
          dispose: vi.fn()
        }) satisfies SubprocessHandle,
      onSessionReaped: (sessionId, programExit) => reaped.push({ sessionId, programExit })
    })
  })

  afterEach(async () => {
    await host.dispose()
  })

  async function startProgram(onExit = vi.fn()) {
    const result = await host.createOrAttach({
      sessionId: 'program-1',
      cols: 80,
      rows: 24,
      program: PROGRAM,
      streamClient: { onData: vi.fn(), onExit }
    })
    emitData('RESULT 42\r\n')
    return result
  }

  it('keeps the exit and screen of a program whose only client detached', async () => {
    const result = await startProgram()
    host.detach('program-1', result.attachToken)
    exitProgram(7)
    await vi.waitFor(() => expect(reaped).toHaveLength(1))
    expect(reaped[0].programExit).toMatchObject({ code: 7, incarnationId: result.incarnationId })
    expect(reaped[0].programExit?.completedOutput?.data).toContain('RESULT 42')
  })

  it('leaves nothing for the reap when an attached client already heard the exit', async () => {
    const onExit = vi.fn()
    await startProgram(onExit)
    exitProgram(7)
    await vi.waitFor(() => expect(reaped).toHaveLength(1))
    expect(onExit).toHaveBeenCalledWith(
      7,
      expect.any(String),
      expect.anything(),
      expect.objectContaining({ data: expect.stringContaining('RESULT 42') })
    )
    expect(reaped[0].programExit).toBeUndefined()
  })
})
