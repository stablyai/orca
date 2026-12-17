import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { stubWriteSettlement } from '../../../../providers/testing/settled-pty-write-stub'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { TERMINAL_SEND_METHODS } from './terminal-send-method'

it('restores the order of chat RPCs and stops the entire suffix at a refused attachment', async () => {
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.setPtyController({
    write: () => true,
    writeWithSettlement: (_ptyId, data) => {
      writes.push(data)
      return stubWriteSettlement(data !== 'B')
    },
    kill: () => true,
    getForegroundProcess: async () => 'codex'
  })
  const terminal = runtime.preAllocateHandleForPty('pty')
  runtime.registerPty('pty', 'worktree')
  const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
  const phases = ['A', 'B', 'caption', '\r', 'next']
  const ids = phases.map(() => randomUUID())
  try {
    const calls = phases.map((text, index) => ({
      id: ids[index],
      authToken: '',
      method: 'terminal.send',
      params: {
        terminal,
        text,
        client: { id: 'orca-desktop', type: 'desktop' },
        chatWrite: { id: ids[index], after: ids[index - 1], delayMs: 0 }
      }
    }))
    const replies = await Promise.all(
      calls.toReversed().map((request) => dispatcher.dispatch(request))
    )
    expect(writes).toEqual(['A', 'B'])
    expect(replies[0]).toMatchObject({
      ok: true,
      result: { send: { accepted: false, bytesWritten: 0 } }
    })
  } finally {
    await runtime.onPtyExit('pty', 0)
  }
})
