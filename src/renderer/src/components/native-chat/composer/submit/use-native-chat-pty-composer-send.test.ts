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
      onPendingSendAbandoned: delivery.returnToComposer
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
  const noticed = () =>
    result.current.delivery.pending.map(({ id, text }) => ({
      text,
      recoverable: result.current.delivery.notices.get(`pending:${id}`)?.onEdit !== undefined
    }))
  return { result, typed, wait, noticed }
}

it('keeps every message a server never confirmed and never sends one twice', async () => {
  const chat = openChat('pane-cut', () => cut)
  act(() => void chat.result.current.send())
  await chat.wait(60_000)
  expect(chat.noticed()).toEqual([{ text: MESSAGE, recoverable: true }])
  expect(chat.typed.filter((text) => text.includes(MESSAGE))).toHaveLength(1)

  act(() => void chat.result.current.send())
  await chat.wait(60_000)
  expect(chat.noticed()).toEqual([
    { text: MESSAGE, recoverable: true },
    { text: MESSAGE, recoverable: true }
  ])
})

it('sends Enter without waiting for an answer and offers recovery only after the last one', async () => {
  const body = Promise.withResolvers<unknown>()
  const chat = openChat('pane-slow', (typed) => (typed.includes(MESSAGE) ? body.promise : accepted))
  act(() => void chat.result.current.send())
  await chat.wait(14_000)
  expect(chat.typed.at(-1)).toBe('\r')
  body.resolve(cut)
  await chat.wait(19_000)
  expect(chat.noticed()).toEqual([{ text: MESSAGE, recoverable: false }])
  await chat.wait(2_000)
  expect(chat.noticed()).toEqual([{ text: MESSAGE, recoverable: true }])
})
