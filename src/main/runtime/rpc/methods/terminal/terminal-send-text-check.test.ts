import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { TERMINAL_SEND_METHODS } from './terminal-send-method'

afterEach(() => vi.restoreAllMocks())

it('writes a large text before the Enter that was sent after it', async () => {
  const runtime = new OrcaRuntimeService()
  let written = ''
  runtime.setPtyController({
    write: (_ptyId, data) => {
      written += data
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'bash'
  })
  runtime.registerPty('pty-1', 'wt-1')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test registers a PTY and reads its runtime handle.
  const internals = runtime as unknown as {
    issuePtyHandle: (pty: unknown) => string
    ptysById: Map<string, unknown>
  }
  const terminal = internals.issuePtyHandle(internals.ptysById.get('pty-1'))
  const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
  const send = (id: string, params: { text?: string; enter?: boolean }) =>
    dispatcher.dispatch({
      id,
      authToken: '',
      method: 'terminal.send',
      params: { terminal, ...params }
    })
  // One PTY chunk; the slow clock makes its check pause as on a busy machine, whatever this one's speed.
  const text = 'a;'.repeat(8_000)
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.01))

  try {
    const sends = await Promise.all([send('paste', { text }), send('enter', { enter: true })])
    expect(sends).toMatchObject([{ ok: true }, { ok: true }])
    expect(written.indexOf('\r')).toBe(16_000)
    expect(written).toHaveLength(16_001)
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})
