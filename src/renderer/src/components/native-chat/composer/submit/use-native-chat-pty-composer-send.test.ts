// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { readTerminalComposerDraft } from '@/components/terminal-pane/chat/terminal-composer-draft-read'
import { resolveNativeChatLaunchDraftSend } from '../../drafts/native-chat-launch-draft-send'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { useNativeChatSendLifecycle } from '../../session/terminal/send/use-native-chat-send-lifecycle'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'

const MESSAGE = 'fix the login bug'
const PTY = toRemoteRuntimePtyId('terminal', 'server')
const reply = (result: unknown) => ({ ok: true, result, _meta: { runtimeId: 'server' } })
const cut = {
  ok: false,
  error: { code: 'remote_runtime_unavailable', message: 'Connection lost' },
  _meta: { runtimeId: 'server' }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function openChat(paneKey: string, answer: () => unknown, backend = false) {
  const ptyId = backend ? 'local' : PTY
  const agent = backend ? 'claude' : 'codex'
  const typed: string[] = []
  const status = {
    runtimeId: 'server',
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
  }
  vi.stubGlobal('api', {
    pty: {
      onReconnected: backend ? () => () => {} : undefined,
      writeAccepted: async (_id: string, data: string) => {
        typed.push(data)
        return answer()
      }
    },
    runtimeEnvironments: {
      getStatus: async () => reply(status),
      call: async ({ method, params }: { method: string; params?: { text?: string } }) => {
        if (method === 'terminal.send') {
          typed.push(params?.text ?? '')
          return answer()
        }
        return reply(method === 'terminal.submitInput' ? { input: '\r' } : status)
      }
    }
  })
  const { result } = renderHook(() => {
    const delivery = useNativeChatPendingDelivery({
      paneKey,
      terminalTabId: 'tab',
      agent,
      turnEpoch: null,
      session: { messages: [], hasMore: false, readPhase: 'ready', sessionId: 'session' }
    })
    const lifecycle = useNativeChatSendLifecycle('tab', ptyId, delivery.cancel, {
      inputOwnedByCard: false,
      onPendingSendAbandoned: delivery.returnToComposer
    })
    const send = useNativeChatPtyComposerSend({
      agent,
      draft: MESSAGE,
      draftScopeKey: paneKey,
      imageAttachments: [],
      disabled: false,
      isDispatchingSessionOption: false,
      launchDraftResolved: true,
      readTerminalDraft: () => (backend ? '' : null),
      resolveTarget: () => ({ ptyId }),
      classifySend: () => 'chat',
      onOptimisticSend: delivery.record,
      optimisticSendOutcome: delivery,
      onCommandSent: () => {},
      sessionOptionsSurface: null,
      terminalTabId: 'tab',
      trackPendingSend: lifecycle.trackPendingSend,
      setDraft: () => {},
      setCaret: () => {},
      clearSkillOrigin: () => {},
      clearImageAttachments: () => {},
      setNotice: () => {}
    })
    return { delivery, send }
  })
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms).then(() => undefined))
  const shown = () =>
    result.current.delivery.pending.map(({ id, text }) => ({
      text,
      sending: result.current.delivery.notices.get(`pending:${id}`)?.sending === true
    }))
  return { result, typed, wait, shown }
}

it('stops claiming to send a message a server never confirmed, and never sends it twice', async () => {
  const chat = openChat('pane-cut', () => cut)
  act(() => void chat.result.current.send())
  await chat.wait(60_000)
  expect(chat.shown()).toEqual([{ text: MESSAGE, sending: false }])
  expect(chat.typed.filter((text) => text.includes(MESSAGE))).toHaveLength(1)

  act(() => void chat.result.current.send())
  await chat.wait(60_000)
  expect(chat.shown()).toEqual([
    { text: MESSAGE, sending: false },
    { text: MESSAGE, sending: false }
  ])
})

it('marks a message when the core dies with its text in flight and never resends it', async () => {
  const write = Promise.withResolvers<boolean>()
  const chat = openChat('pane-backend', () => write.promise, true)
  act(() => void chat.result.current.send())
  await chat.wait(120)
  expect(chat.typed).toEqual([MESSAGE])
  write.reject(new Error('Connection lost'))
  await chat.wait(0)
  await chat.wait(24_000)
  const { pending, notices } = chat.result.current.delivery
  expect(pending.map((entry) => entry.text)).toEqual([MESSAGE])
  expect(notices.get(`pending:${pending[0]!.id}`)).toEqual({ text: expect.any(String) })
  expect(chat.typed).toEqual([MESSAGE])
})

it('refuses a send over a scrolled terminal draft that no clear can empty', async () => {
  const terminal = new Terminal({ cols: 80, rows: 40, allowProposedApi: true })
  const clearFor = async (lines: number, seed?: string, launchDraftResolved = false) => {
    const draft = Array.from({ length: lines }, (_, index) => `line ${index + 1}`).join('\r\n  ')
    const written = Promise.withResolvers<void>()
    terminal.write(
      `\x1b[H\x1b[2J─── ↑ 1 more ${'─'.repeat(67)}\r\n  \x1b7${draft}\r\n─── ↓ 2 more ${'─'.repeat(67)}\x1b8`,
      written.resolve
    )
    await vi.advanceTimersByTimeAsync(50)
    await written.promise
    expect(readTerminalComposerDraft(terminal)).toBeNull()
    return resolveNativeChatLaunchDraftSend({
      launchDraft: seed === undefined ? null : { agent: 'claude', text: seed },
      launchDraftResolved,
      agent: 'claude',
      readInputLine: (options) => readTerminalComposerDraft(terminal, options)
    }).sendOptions.clearInput
  }
  try {
    expect(await clearFor(13)).toBeNull()
    expect(await clearFor(10)).toHaveLength(58)
    // Orca's own unsent launch prompt is one line here, however many rows it wraps to.
    const wrapped = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join(' ')
    expect(await clearFor(13, wrapped)).toHaveLength(34)
    expect(await clearFor(13, wrapped, true)).toBeNull()
    // The person typed more into it, so the seed no longer tells how much there is to clear.
    expect(await clearFor(13, 'line 1')).toBeNull()
    expect(await clearFor(13, 'line\n'.repeat(15))).toBeNull()
  } finally {
    terminal.dispose()
  }
})
