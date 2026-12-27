import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { CLIENT_WRITE_METHODS } from '../client-writes/client-write-methods'
import { TERMINAL_SEND_METHODS } from './terminal-send-method'
import { TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS } from './terminal-viewport-methods'

const SECRET_BEARER_TOKEN = 'secret-bearer-token-do-not-leak-0123456789abcdef'

describe('mobile terminal driver identity boundary', () => {
  it('replaces mobile bearer-token client.id with pairedDeviceId before publishing driver state', async () => {
    const runtime = new OrcaRuntimeService()
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash'
    })
    runtime.registerPty('pty-1', 'wt-1')
    const { records } = runtime.parts
    const handle = records.issuePtyHandle(records.ptysById.get('pty-1')!)
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [...TERMINAL_SEND_METHODS, ...TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS]
    })

    const observedDrivers: unknown[] = []
    const unsubscribe = runtime.subscribeToDriverChanges('pty-1', (driver) => {
      observedDrivers.push(driver)
    })

    try {
      await runtime.handleMobileSubscribe('pty-1', 'dev-mobile-1', { cols: 80, rows: 24 })
      const response = await dispatcher.dispatch(
        {
          id: 'req-1',
          authToken: '',
          method: 'terminal.send',
          params: {
            terminal: handle,
            text: 'ls\r',
            client: { id: SECRET_BEARER_TOKEN, type: 'mobile' }
          }
        },
        {
          callerScope: { kind: 'mobile', delegated: false },
          pairedDeviceId: 'dev-mobile-1',
          clientId: SECRET_BEARER_TOKEN,
          clientKind: 'mobile',
          caller: { kind: 'paired-device', deviceId: 'dev-mobile-1' }
        }
      )
      expect(response.ok).toBe(true)
      expect(runtime.getDriver('pty-1')).toEqual({ kind: 'mobile', clientId: 'dev-mobile-1' })
      expect(JSON.stringify(observedDrivers)).not.toContain(SECRET_BEARER_TOKEN)
      expect(observedDrivers).toContainEqual({ kind: 'mobile', clientId: 'dev-mobile-1' })

      runtime.onClientDisconnected('dev-mobile-1')
      expect(runtime.getDriver('pty-1')).toEqual({ kind: 'idle' })
    } finally {
      unsubscribe()
      await runtime.onPtyExit('pty-1', 0)
    }
  })

  it('presses Enter for a remembered send whose viewing phone disconnects after the text', async () => {
    const runtime = new OrcaRuntimeService()
    const socket = new AbortController()
    const text = 'note a\nnote b'
    const writes: string[] = []
    runtime.setPtyController({
      write: (_ptyId, data) => {
        writes.push(data)
        if (data === text) {
          socket.abort()
          runtime.onClientDisconnected('dev-mobile-1')
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'bash'
    })
    runtime.registerPty('pty-1', 'wt-1')
    const { records } = runtime.parts
    const terminal = records.issuePtyHandle(records.ptysById.get('pty-1')!)
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [...TERMINAL_SEND_METHODS, ...CLIENT_WRITE_METHODS]
    })
    const phone = {
      callerScope: { kind: 'mobile', delegated: false },
      pairedDeviceId: 'dev-mobile-1',
      clientKind: 'mobile',
      caller: { kind: 'paired-device', deviceId: 'dev-mobile-1' }
    } as const

    try {
      await runtime.handleMobileSubscribe('pty-1', 'dev-mobile-1', { cols: 80, rows: 24 })
      await dispatcher.dispatch(
        {
          id: 'req-1',
          authToken: '',
          method: 'terminal.send',
          params: { terminal, text, enter: true, clientWriteId: 'write-1' }
        },
        { ...phone, signal: socket.signal }
      )
      const answer = await dispatcher.dispatch(
        {
          id: 'req-2',
          authToken: '',
          method: 'clientWrite.answer',
          params: { method: 'terminal.send', clientWriteId: 'write-1' }
        },
        phone
      )

      expect(writes).toEqual([text, '\r'])
      expect(answer).toMatchObject({ ok: true, result: { send: { accepted: true } } })
      expect(runtime.getDriver('pty-1')).toEqual({ kind: 'idle' })
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  })
})
