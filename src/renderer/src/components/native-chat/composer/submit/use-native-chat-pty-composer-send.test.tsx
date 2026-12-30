// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'

const MESSAGE = 'fix the login bug'
const reply = (result: unknown) => ({ ok: true, result, _meta: { runtimeId: 'server' } })
const cut = (data?: { requestSent: false }) => ({
  ok: false,
  error: { code: 'remote_runtime_unavailable', message: 'Connection lost', ...(data && { data }) },
  _meta: { runtimeId: 'server' }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// Only the connection to the server is fake.
it.each([
  { when: 'before the message left', failure: cut({ requestSent: false }), delivery: 'rejected' },
  { when: 'after the message left', failure: cut(), delivery: 'unconfirmed' }
])('keeps a message whose connection was cut $when, unsent again', async (scenario) => {
  vi.useFakeTimers()
  const bodies: string[] = []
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
          if (params?.text?.includes(MESSAGE)) {
            bodies.push(params.text)
          }
          return scenario.failure
        }
        return reply(method === 'terminal.submitInput' ? { input: '\r' } : status)
      }
    }
  })
  const paneKey = `pane-${scenario.delivery}`
  const { result } = renderHook(() => {
    const delivery = useNativeChatPendingDelivery({
      paneKey,
      terminalTabId: 'tab',
      agent: 'codex',
      turnEpoch: null,
      session: { messages: [], hasMore: false, readPhase: 'ready', sessionId: 'session' }
    })
    const send = useNativeChatPtyComposerSend({
      agent: 'codex',
      draft: MESSAGE,
      draftScopeKey: paneKey,
      imageAttachments: [],
      disabled: false,
      isDispatchingSessionOption: false,
      launchDraftResolved: true,
      readTerminalDraft: () => '',
      resolveTarget: () => ({ ptyId: toRemoteRuntimePtyId('terminal', 'server') }),
      classifySend: () => 'chat',
      onOptimisticSend: delivery.record,
      optimisticSendOutcome: delivery,
      onCommandSent: () => {},
      sessionOptionsSurface: null,
      terminalTabId: 'tab',
      trackPendingSend: () => {},
      setDraft: () => {},
      setCaret: () => {},
      clearSkillOrigin: () => {},
      clearImageAttachments: () => {},
      setNotice: () => {}
    })
    return { delivery, send }
  })

  act(() => void result.current.send())
  await act(() => vi.advanceTimersByTimeAsync(60_000).then(() => undefined))

  const [entry] = result.current.delivery.pending
  expect(entry).toMatchObject({ text: MESSAGE, delivery: scenario.delivery })
  expect(result.current.delivery.notices.get(`pending:${entry?.id}`)).toMatchObject({
    text: expect.any(String),
    onEdit: expect.any(Function)
  })
  expect(bodies).toHaveLength(1)
})
