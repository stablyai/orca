// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { useNativeChatSendLifecycle } from '../../session/terminal/send/use-native-chat-send-lifecycle'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'

const MESSAGE = 'fix the login bug'
const PTY = toRemoteRuntimePtyId('terminal', 'server')
const reply = (result: unknown) => ({ ok: true, result, _meta: { runtimeId: 'server' } })
const accepted = reply({ send: { accepted: true } })
const cut = (data?: { requestSent: false }) => ({
  ok: false,
  error: { code: 'remote_runtime_unavailable', message: 'Connection lost', ...(data && { data }) },
  _meta: { runtimeId: 'server' }
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A Codex chat on a server; only the connection to that server is fake. */
function openChat(paneKey: string, answer: (typed: string) => unknown) {
  const typed: string[] = []
  const status = {
    runtimeId: 'server',
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
  }
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      getStatus: async () => reply(status),
      call: async ({ method, params }: { method: string; params?: { text?: string } }) => {
        if (method === 'terminal.send') {
          typed.push(params?.text ?? '')
          return answer(params?.text ?? '')
        }
        return reply(method === 'terminal.submitInput' ? { input: '\r' } : status)
      }
    }
  })
  const { result } = renderHook(() => {
    const delivery = useNativeChatPendingDelivery({
      paneKey,
      terminalTabId: 'tab',
      agent: 'codex',
      turnEpoch: null,
      session: { messages: [], hasMore: false, readPhase: 'ready', sessionId: 'session' }
    })
    const lifecycle = useNativeChatSendLifecycle('tab', PTY, delivery.cancel, {
      inputOwnedByCard: false,
      onPendingSendAbandoned: delivery.returnToComposer,
      keepEnteredSends: true
    })
    const send = useNativeChatPtyComposerSend({
      agent: 'codex',
      draft: MESSAGE,
      draftScopeKey: paneKey,
      imageAttachments: [],
      disabled: false,
      isDispatchingSessionOption: false,
      launchDraftResolved: true,
      readTerminalDraft: () => null,
      resolveTarget: () => ({ ptyId: PTY }),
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
    return { delivery, lifecycle, send }
  })
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms).then(() => undefined))
  const expectKeptOnce = (outcome: 'rejected' | 'unconfirmed') => {
    const { pending, notices } = result.current.delivery
    expect(pending).toMatchObject([{ text: MESSAGE, delivery: outcome }])
    expect(notices.get(`pending:${pending[0]?.id}`)).toMatchObject({
      text: expect.any(String),
      onEdit: expect.any(Function)
    })
    expect(typed.filter((text) => text.includes(MESSAGE))).toHaveLength(1)
  }
  return { result, typed, wait, expectKeptOnce }
}

it.each([
  { when: 'before it left', failure: cut({ requestSent: false }), outcome: 'rejected' },
  { when: 'after it left', failure: cut(), outcome: 'unconfirmed' }
] as const)('keeps a message cut off $when and never sends it twice', async (row) => {
  const chat = openChat(`pane-${row.outcome}`, () => row.failure)
  act(() => void chat.result.current.send())
  await chat.wait(60_000)
  chat.expectKeptOnce(row.outcome)
})

it('keeps a message when Escape is pressed before its lost Enter is reported', async () => {
  const enter = Promise.withResolvers<unknown>()
  const chat = openChat('pane-escape', (typed) => (typed === '\r' ? enter.promise : accepted))
  act(() => void chat.result.current.send())
  await chat.wait(5_000)
  expect(chat.typed.at(-1)).toBe('\r')
  act(() => chat.result.current.lifecycle.cancelPendingSends())
  enter.resolve(cut())
  await chat.wait(60_000)
  chat.expectKeptOnce('unconfirmed')
})
