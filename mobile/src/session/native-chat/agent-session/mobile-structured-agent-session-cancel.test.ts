import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  requestMobileStructuredAgentSessionCancel,
  useMobileStructuredRequestCancel
} from './mobile-structured-agent-session-cancel'
import { structuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import {
  approval,
  marker,
  openingBatch,
  tailPage
} from '../../../../../src/shared/agent-session/requests/agent-session-current-requests-open.test-fixture'
import type { AgentJournalRenderItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { reduceStructuredChatState } from '../transcript/persistence/mobile-native-chat-transcript-writer'

vi.mock('../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'Needs a newer Orca on Fixture host', action: null })
}))

const KEY = 'key-this-host'
const SESSION = 'session-a'
const card = approval('a1', 2)
const prompt = { itemId: 'a1', expectedRevision: 1 }

function state(
  client: RpcClient,
  phase: 'awaiting' | 'answered',
  items: AgentJournalRenderItem[] = [card],
  { key = KEY, sessionId = SESSION } = {}
): StructuredAgentSessionState {
  const source = { client, key }
  const page = tailPage(sessionId, items, {
    latestTurn: { itemId: 'turn-row', observedAt: 0, turn: { turnId: 'turn-1', state: 'running' } }
  })
  const history = reduceStructuredChatState(
    EMPTY_STRUCTURED_AGENT_SESSION,
    { type: 'history-page', page },
    0,
    source
  )
  const first = marker(sessionId, 'v1')
  const opened = reduceStructuredChatState(
    history,
    { type: 'event', event: openingBatch(sessionId, 2, first), opensSubscription: true },
    0,
    source
  )
  expect(opened.requestMarker).toEqual(first)
  return phase === 'awaiting'
    ? opened
    : reduceStructuredChatState(
        opened,
        { type: 'requests-complete', marker: first, items },
        0,
        source
      )
}

function cancel(
  client: RpcClient,
  promptCancelSupported: boolean | null,
  current = state(client, 'awaiting'),
  onSendError: (message: string) => void = () => {}
) {
  return requestMobileStructuredAgentSessionCancel({
    client,
    sessionId: SESSION,
    sessionKey: KEY,
    enabled: true,
    stateRef: { current },
    promptCancelSupported,
    prompt,
    hostAnswersRepeatedStops: true,
    hostStopsConversation: false,
    inFlight: new Map(),
    onSendError
  })
}

function rpc() {
  const sendRequest = vi.fn(async () => ({
    ok: true,
    result: { ok: true, value: { cancelled: true } }
  }))
  return { client: { sendRequest } as unknown as RpcClient, sendRequest }
}

describe('mobile Cancel while the host has not answered its marker', () => {
  it('after the host answered, without prompt cancel, still stops the turn, as today', async () => {
    const { client, sendRequest } = rpc()
    expect(await cancel(client, false, state(client, 'answered'))).toBe(true)
    expect(sendRequest).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['without prompt cancel', false],
    ['with prompt cancel unknown', null]
  ] as const)('%s, sends nothing on every press', async (_name, supported) => {
    const { client, sendRequest } = rpc()
    const onSendError = vi.fn()
    expect(await cancel(client, supported, undefined, onSendError)).toBe(false)
    expect(await cancel(client, supported, undefined, onSendError)).toBe(false)
    expect(sendRequest).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledWith('Stop not sent')
  })

  it('with prompt cancel, sends nothing for a card no longer shown at that revision', async () => {
    const { client, sendRequest } = rpc()
    expect(await cancel(client, true, state(client, 'awaiting', [{ ...card, revision: 2 }]))).toBe(
      false
    )
    expect(await cancel(client, true, state(client, 'awaiting', []))).toBe(false)
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it("refuses while awaiting when the state it reads is another session's", async () => {
    const { client, sendRequest } = rpc()
    const foreign = state(client, 'awaiting', [card], { sessionId: 'session-other' })
    expect(await cancel(client, true, foreign)).toBe(false)
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('refuses while awaiting when the state read was reduced for another chat key', async () => {
    const { client, sendRequest } = rpc()
    const foreign = state(client, 'awaiting', [card], { key: 'key-other-host' })
    expect(await cancel(client, true, foreign)).toBe(false)
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('binds the mounted Cancel to its client across a same-key replacement and local loading', async () => {
    const old = rpc()
    const next = rpc()
    const hostSupport = structuredAgentSessionHostSupport([
      AGENT_SESSION_PROMPT_CANCEL_RUNTIME_CAPABILITY
    ])
    const stateRef = { current: state(old.client, 'awaiting') }
    let cancelPrompt: ReturnType<typeof useMobileStructuredRequestCancel> = async () => false
    function Harness({ client }: { client: RpcClient }): null {
      cancelPrompt = useMobileStructuredRequestCancel({
        client,
        enabled: true,
        hostSupport,
        onSendError: () => {},
        sessionId: SESSION,
        sessionKey: KEY,
        stateRef
      })
      return null
    }
    let renderer: ReactTestRenderer | undefined
    try {
      act(() => {
        renderer = create(createElement(Harness, { client: old.client }))
      })
      const original = cancelPrompt
      act(() => {
        renderer?.update(createElement(Harness, { client: next.client }))
      })
      expect(await original(prompt)).toBe(false)
      expect(await cancelPrompt(prompt)).toBe(false)
      stateRef.current = reduceStructuredChatState(stateRef.current, { type: 'loading' }, 0, {
        client: next.client,
        key: KEY
      })
      expect(await cancelPrompt(prompt)).toBe(false)
      expect(old.sendRequest).not.toHaveBeenCalled()
      expect(next.sendRequest).not.toHaveBeenCalled()

      stateRef.current = state(next.client, 'awaiting')
      expect(await cancelPrompt(prompt)).toBe(true)
      expect(next.sendRequest).toHaveBeenCalledExactlyOnceWith(
        'agentSession.cancel',
        {
          envelope: {
            sessionId: SESSION,
            expectedRuntimeFence: 1,
            clientOperationId: expect.any(String),
            payloadFingerprint: 'b84dc0ee16943965bbdcc86b6529f5f9bad9f6a1431039c0f3f948040888e11e'
          },
          turnId: 'turn-1',
          prompt
        },
        { timeoutMs: 15_000, budgetSpansConnect: true }
      )
    } finally {
      act(() => {
        renderer?.unmount()
      })
    }
  })
})
