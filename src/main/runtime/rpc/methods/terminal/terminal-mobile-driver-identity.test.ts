import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test registers a PTY and reads its runtime handle.
    const internals = runtime as unknown as {
      issuePtyHandle: (pty: unknown) => string
      ptysById: Map<string, unknown>
    }
    const handle = internals.issuePtyHandle(internals.ptysById.get('pty-1'))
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
})
