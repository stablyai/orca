import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

const COMPOSER = '\x1b[?2004h\x1b[?1049h› Ask Codex to do anything\r\n'

/** A live terminal with a Codex composer, recording every PTY write. */
function agentTerminal() {
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'codex',
    getSize: () => ({ cols: 100, rows: 30 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected registration a spawned worker terminal goes through; no public seam exists.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, unknown>
    handles: Map<string, unknown>
  }
  internals.registerPty('pty-1', 'wt-1')
  runtime.onPtyData('pty-1', COMPOSER, 1)
  internals.issuePtyHandle(internals.ptysById.get('pty-1'))
  const [handle] = internals.handles.keys()
  return { runtime, writes, handle }
}

it('a send cancelled while it waits for the queue turn never writes its prompt', async () => {
  const { runtime, writes, handle } = agentTerminal()
  let releaseFirst: () => void = () => {}
  const firstWriteGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const first = runtime.sendTerminalAgentPrompt(handle, 'First holds its write. '.repeat(50), {
    inputKind: 'orchestration',
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId: 'req-1',
    beforeWrite: () => firstWriteGate
  })
  const caller = new AbortController()
  const queued = runtime.sendTerminalAgentPrompt(handle, 'Cancelled while queued.', {
    inputKind: 'orchestration',
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId: 'req-2',
    signal: caller.signal
  })
  await new Promise((resolve) => setImmediate(resolve))
  caller.abort()
  await expect(queued).rejects.toThrow('terminal_prompt_queued_cancelled')
  releaseFirst()
  const sent = await first
  expect(sent.accepted).toBe(true)
  // The cancelled prompt's text must never reach the terminal, even after the queue frees.
  expect(writes.join('')).not.toContain('Cancelled while queued.')
  await runtime.onPtyExit('pty-1', 0)
})

it('logs that a prompt waited behind another', async () => {
  const { runtime, handle } = agentTerminal()
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  let releaseFirst: () => void = () => {}
  const firstWriteGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const first = runtime.sendTerminalAgentPrompt(handle, 'First holds its write. '.repeat(50), {
    inputKind: 'orchestration',
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId: 'req-1',
    beforeWrite: () => firstWriteGate
  })
  const second = runtime.sendTerminalAgentPrompt(handle, 'Second waits its turn.', {
    inputKind: 'orchestration',
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId: 'req-2'
  })
  await new Promise((resolve) => setImmediate(resolve))
  releaseFirst()
  await Promise.all([first, second])
  expect(info).toHaveBeenCalledWith(expect.stringMatching(/waited \d+ms behind another on pty-1/))
  info.mockRestore()
  await runtime.onPtyExit('pty-1', 0)
})
