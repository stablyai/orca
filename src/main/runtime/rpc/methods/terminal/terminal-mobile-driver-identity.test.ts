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
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash'
    })
    runtime.parts.registry.registerPty('pty-1', 'wt-1')
    const { records } = runtime.parts
    const handle = records.issuePtyHandle(records.ptysById.get('pty-1')!)
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [...TERMINAL_SEND_METHODS, ...TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS]
    })

    const observedDrivers: unknown[] = []
    const unsubscribe = runtime.parts.views.subscribeToDriverChanges('pty-1', (driver) => {
      observedDrivers.push(driver)
    })

    try {
      await runtime.parts.views.handleMobileSubscribe('pty-1', 'dev-mobile-1', {
        cols: 80,
        rows: 24
      })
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
      expect(runtime.parts.views.getDriver('pty-1')).toEqual({
        kind: 'mobile',
        clientId: 'dev-mobile-1'
      })
      expect(JSON.stringify(observedDrivers)).not.toContain(SECRET_BEARER_TOKEN)
      expect(observedDrivers).toContainEqual({ kind: 'mobile', clientId: 'dev-mobile-1' })

      runtime.parts.views.onClientDisconnected('dev-mobile-1')
      expect(runtime.parts.views.getDriver('pty-1')).toEqual({ kind: 'idle' })
    } finally {
      unsubscribe()
      await runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('clears nothing that was typed after the line was read', async () => {
    const runtime = new OrcaRuntimeService()
    const writes: string[] = []
    runtime.parts.ptyHost.setPtyController({
      write: (_, data) => writes.push(data) > 0,
      kill: () => true,
      getForegroundProcess: async () => 'bash'
    })
    runtime.parts.registry.registerPty('pty-1', 'wt-1')
    const { records } = runtime.parts
    const terminal = records.issuePtyHandle(records.ptysById.get('pty-1')!)
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    const clear = (typed: number) =>
      dispatcher.dispatch({
        id: 'req-1',
        authToken: '',
        method: 'terminal.send',
        params: { terminal, text: '\x15', typed }
      })
    try {
      records.terminalRunFacts.recordInput('pty-1', 'driving', 'late pier')
      expect(await clear(0)).toMatchObject({ result: { send: { accepted: false } } })
      expect(writes).toEqual([])
      expect(await clear(1)).toMatchObject({ result: { send: { accepted: true } } })
      expect(writes).toEqual(['\x15'])
    } finally {
      await runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('presses Enter for a remembered send whose viewing phone disconnects after the text', async () => {
    const phone = await viewingPhone((data) => data === NOTES)
    try {
      await phone.sendNotes()

      expect(phone.writes).toEqual([NOTES, '\r'])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: true } }
      })
      expect(phone.runtime.parts.views.getDriver('pty-1')).toEqual({ kind: 'idle' })
    } finally {
      await phone.runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('types nothing for a remembered send whose phone disconnects while the launch composer holds it', async () => {
    const phone = await viewingPhone()
    const held = Promise.withResolvers<void>()
    const composerReady = Promise.withResolvers<boolean>()
    phone.runtime.parts.startupPrompts.launchComposerReady = () => {
      held.resolve()
      return composerReady.promise
    }
    try {
      const sent = phone.sendNotes()
      await held.promise
      phone.disconnect()
      composerReady.resolve(true)
      await sent

      expect(phone.writes).toEqual([])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: false } }
      })
    } finally {
      await phone.runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })
})

const NOTES = 'note a\nnote b'

/** A phone viewing pty-1 that sends notes it can ask about later; it can drop right after a write. */
async function viewingPhone(disconnectsAfter: (data: string) => boolean = () => false) {
  const runtime = new OrcaRuntimeService()
  const socket = new AbortController()
  const writes: string[] = []
  const disconnect = (): void => {
    socket.abort()
    runtime.parts.views.onClientDisconnected('dev-mobile-1')
  }
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId, data) => {
      writes.push(data)
      if (disconnectsAfter(data)) {
        disconnect()
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'bash'
  })
  runtime.parts.registry.registerPty('pty-1', 'wt-1')
  const { records } = runtime.parts
  const terminal = records.issuePtyHandle(records.ptysById.get('pty-1')!)
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...TERMINAL_SEND_METHODS, ...CLIENT_WRITE_METHODS]
  })
  const caller = {
    callerScope: { kind: 'mobile', delegated: false },
    pairedDeviceId: 'dev-mobile-1',
    clientKind: 'mobile',
    caller: { kind: 'paired-device', deviceId: 'dev-mobile-1' }
  } as const
  await runtime.parts.views.handleMobileSubscribe('pty-1', 'dev-mobile-1', { cols: 80, rows: 24 })
  return {
    runtime,
    writes,
    disconnect,
    sendNotes: () =>
      dispatcher.dispatch(
        {
          id: 'req-1',
          authToken: '',
          method: 'terminal.send',
          params: { terminal, text: NOTES, enter: true, clientWriteId: 'write-1' }
        },
        { ...caller, signal: socket.signal }
      ),
    askForAnswer: () =>
      dispatcher.dispatch(
        {
          id: 'req-2',
          authToken: '',
          method: 'clientWrite.answer',
          params: { method: 'terminal.send', clientWriteId: 'write-1' }
        },
        caller
      )
  }
}
