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
import { NO_NATIVE_CHAT_PICKER_USE } from '../pickers/native-chat-picker-use-recording'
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

/** A Codex chat on a server; only the connection to that server is fake. */
function openChat(paneKey: string, answer: () => unknown) {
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
      captureTypedUse: () => NO_NATIVE_CHAT_PICKER_USE,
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
