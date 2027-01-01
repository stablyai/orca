import { describe, expect, it, vi } from 'vitest'
import { AGENT_TUI_CLEAR_INPUT_MAX } from '#shared/agent-launch/startup/agent-tui-input-clear'
import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import { readTerminalQuestion } from '#shared/terminal/input/terminal-question'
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

  it('types and submits a message asked for whole though its phone leaves after the clear', async () => {
    const phone = await viewingPhone((data) => data === AGENT_TUI_CLEAR_INPUT_MAX)
    try {
      await phone.sendNotes({
        client: { id: 'dev-mobile-1', type: 'mobile' },
        clearInput: true,
        precedingWrites: [{ text: 'photo.png', settleMs: 0 }]
      })

      expect(phone.writes).toEqual([AGENT_TUI_CLEAR_INPUT_MAX, 'photo.png', NOTES, '\r'])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: true } }
      })
    } finally {
      await phone.runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('stops an answer at Escape, so its later keys never reach the prompt', async () => {
    const client = { id: 'dev-mobile-1', type: 'mobile' }
    let phone!: Awaited<ReturnType<typeof viewingPhone>>
    let escaped: Promise<unknown> | undefined
    phone = await viewingPhone((data) => {
      if (data === '1') {
        escaped = phone.sendNotes({ client, text: '\x1b', enter: false, clientWriteId: undefined })
      }
      return false
    })
    try {
      await phone.sendNotes({
        client,
        text: '2',
        enter: false,
        precedingWrites: [{ text: '1', settleMs: 50 }]
      })
      await escaped

      expect(phone.writes).toEqual(['1', '\x1b'])
      expect(await phone.askForAnswer()).toMatchObject({
        ok: true,
        result: { send: { accepted: false } }
      })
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

  // Allow is a bare "1", and the first command can be answered on the computer while it travels. "y" is a yes
  // in Codex, and a letter of a sentence someone types as the command comes up.
  it('drops a key once its terminal asks what the phone had not shown, but never locks it', async () => {
    const asks = (summary: string) => JSON.stringify({ approval: { tool: 'Bash', summary } })
    let asked = asks('pnpm test')
    let askedAt = 1
    const writes: string[] = []
    const runtime = new OrcaRuntimeService(undefined, undefined, {
      getAgentProviderSessionRowsForPane: (paneKey) => [
        {
          paneKey,
          worktreeId: 'wt-1',
          state: 'waiting',
          prompt: '',
          agentType: 'claude',
          interactivePrompt: asked,
          receivedAt: askedAt,
          stateStartedAt: 1,
          connectionId: null
        }
      ]
    })
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => writes.push(data) > 0,
      kill: () => true,
      getForegroundProcess: async () => 'claude'
    })
    runtime.parts.registry.registerPty('pty-1', 'wt-1', null, {
      tabId: 'tab-1',
      leafId: '11111111-1111-4111-8111-111111111111'
    })
    const { records } = runtime.parts
    const terminal = records.issuePtyHandle(records.ptysById.get('pty-1')!)
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    const type = (text: string, meantFor: object) =>
      dispatcher.dispatch({
        id: text,
        authToken: '',
        method: 'terminal.send',
        params: { terminal, text, ...meantFor }
      })
    const allow = (summary: string) => type('1', { requireInteractivePrompt: asks(summary) })
    try {
      expect(await allow('pnpm test')).toMatchObject({ result: { send: { accepted: true } } })
      asked = asks('git branch -D old')
      expect(await allow('pnpm test')).toMatchObject({ result: { send: { accepted: false } } })
      vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
      askedAt = 10_000
      for (const interactivePromptSeen of [null, threadPromptDigest(asks('pnpm test'))]) {
        expect(await type('y', { interactivePromptSeen })).toMatchObject({
          result: { send: { accepted: false } }
        })
      }
      await type('a', { interactivePromptSeen: threadPromptDigest(asked) })
      // The phone may never hear of it, though the agent keeps reporting it.
      vi.setSystemTime(15_000)
      askedAt = 15_000
      await type('b', { interactivePromptSeen: null })
      expect(writes).toEqual(['1', 'a', 'b'])
    } finally {
      vi.useRealTimers()
      await runtime.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  // Two helpers ask at once: as one is answered the next takes its place, and the hooks name neither in time.
  it('answers only the question the terminal shows, once, and lets a message begun before it go on', async () => {
    const asks = (summary: string) => JSON.stringify({ approval: { tool: 'Bash', summary } })
    const rule = '\u2500'.repeat(40)
    const question = (command: string) => [rule, ` ${command}`, ' Do you want to proceed?']
    const live = (command: string) => [...question(command), ' \u276f 1. Yes', '   2. No']
    const box = ['   1. Yes', '   2. No', rule, '\u276f please', rule]
    const writes: string[] = []
    const runtime = new OrcaRuntimeService()
    runtime.parts.ptyHost.setPtyController({
      write: (_ptyId, data) => writes.push(data) > 0,
      kill: () => true,
      getSize: () => ({ cols: 40, rows: 16 }),
      getForegroundProcess: async () => 'claude'
    })
    const pane = { tabId: 'tab-1', leafId: '11111111-1111-4111-8111-111111111111' }
    runtime.parts.registry.registerPty('pty-1', 'wt-1', null, pane)
    const { records, agents, ingestion } = runtime.parts
    const pty = records.ptysById.get('pty-1')!
    pty.launchAgent = 'claude'
    const terminal = records.issuePtyHandle(pty)
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    const draw = (screen: string[]) =>
      ingestion.onPtyData('pty-1', `\x1b[2J\x1b[H${screen.join('\r\n')}`, Date.now())
    const send = (text: string, meantFor: object) =>
      dispatcher.dispatch({
        id: text,
        authToken: '',
        method: 'terminal.send',
        params: { terminal, text, interactivePromptSeen: null, ...meantFor }
      })
    const sawFirst = {
      screenQuestionSeen: threadPromptDigest(readTerminalQuestion(live('top'))!)
    }
    try {
      for (const command of ['top', 'rm a']) {
        const status = { state: 'waiting' as const, interactivePrompt: asks(command) }
        agents.askedPrompts.follow(`${pane.tabId}:${pane.leafId}`, status, () => {})
      }
      draw(live('top'))
      await send('allow rm', { requireInteractivePrompt: asks('rm a') })
      await send('looks good', { screenQuestionSeen: 'hidden', enter: true })
      // Pressed twice, both keys can arrive before the next one is drawn.
      const [yes, again] = [send('1', sawFirst), send('1', sawFirst)]
      await yes
      draw(live('rm a'))
      await again
      // Its letters stand in "to proceed" too.
      await send('allow top', { requireInteractivePrompt: asks('top') })
      // With a message begun Claude takes no key for an answer.
      draw([...question('rm a'), ...box])
      await send('y', { screenQuestionSeen: null })
      // Words for an answer's own field can arrive together too.
      const field = (words: string) => [...question('rm a'), '   1. Yes', ` \u276f 2. ${words}`]
      const sawSecond = {
        screenQuestionSeen: threadPromptDigest(readTerminalQuestion(live('rm a'))!)
      }
      draw(field('Type something'))
      const [o, k] = [send('o', sawSecond), send('k', sawSecond)]
      await o
      draw(field('o'))
      await k
      expect(writes).toEqual(['1', 'y', 'o', 'k'])
    } finally {
      await runtime.parts.exits.onPtyExit('pty-1', 0)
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
    sendNotes: (extra: object = {}) =>
      dispatcher.dispatch(
        {
          id: 'req-1',
          authToken: '',
          method: 'terminal.send',
          params: { terminal, text: NOTES, enter: true, clientWriteId: 'write-1', ...extra }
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
