import { describe, expect, it, vi } from 'vitest'
import { requestMobileStructuredAgentSessionCancel } from './mobile-structured-agent-session-cancel'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../src/shared/agent-session/requests/agent-session-current-requests-capability'
import type { AgentJournalRenderItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { keyedStructuredState } from '../transcript/persistence/mobile-native-chat-transcript-writer'

const marker = {
  contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  sessionId: 'session-a',
  epoch: 'epoch-a',
  publisher: 'publisher-a',
  revision: 1,
  owner: 'owner-a',
  version: 'v1'
}
const card: AgentJournalRenderItem = {
  itemId: 'a1',
  revision: 1,
  sequence: 2,
  observedAt: 2,
  body: {
    kind: 'approval',
    title: 'Run a command?',
    detail: null,
    options: [{ id: 'allow', label: 'Allow' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

function state(
  phase: 'awaiting' | 'answered',
  items: AgentJournalRenderItem[] = [card]
): StructuredAgentSessionState {
  return {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'epoch-a',
    fence: 1,
    items,
    actionablePromptIds: ['a1'],
    // A running turn the card belongs to, so a turn Stop would otherwise be sendable.
    latestTurn: {
      itemId: 'turn-row',
      observedAt: 0,
      turn: { turnId: 'turn-1', state: 'running' }
    } as never,
    requestMarker: marker,
    ...(phase === 'answered' ? { requestAuthority: marker, currentRequests: items } : {})
  }
}

function cancel(
  current: StructuredAgentSessionState,
  promptCancelSupported: boolean | null,
  request: () => unknown,
  onSendError: (message: string) => void = () => {}
) {
  return requestMobileStructuredAgentSessionCancel({
    client: { sendRequest: request } as unknown as RpcClient,
    sessionId: 'session-a',
    enabled: true,
    stateRef: { current },
    promptCancelSupported,
    prompt: { itemId: 'a1', expectedRevision: 1 },
    hostAnswersRepeatedStops: true,
    hostStopsConversation: false,
    inFlight: new Map(),
    onSendError
  })
}

const unsent = () =>
  vi.fn(async () => {
    throw new Error('not connected in this test')
  })

describe('mobile Cancel while the host has not answered its marker', () => {
  it('after the host answered, without prompt cancel, still stops the turn, as today', async () => {
    const request = unsent()
    await cancel(state('answered'), false, request)
    expect(request).toHaveBeenCalled()
  })

  it.each([
    ['without prompt cancel', false],
    ['with prompt cancel unknown', null]
  ] as const)('%s, sends nothing on every press', async (_name, supported) => {
    const request = vi.fn()
    const onSendError = vi.fn()
    expect(await cancel(state('awaiting'), supported, request, onSendError)).toBe(false)
    expect(await cancel(state('awaiting'), supported, request, onSendError)).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(onSendError).toHaveBeenCalledWith('Stop not sent')
  })

  it('with prompt cancel, names a card still shown at the pressed revision', async () => {
    const request = unsent()
    await cancel(state('awaiting'), true, request)
    expect(request).toHaveBeenCalled()
  })

  it('with prompt cancel, sends nothing for a card no longer shown at that revision', async () => {
    const request = vi.fn()
    expect(await cancel(state('awaiting', [{ ...card, revision: 2 }]), true, request)).toBe(false)
    expect(await cancel(state('awaiting', []), true, request)).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it("refuses while awaiting when the state it reads is another session's", async () => {
    const request = vi.fn()
    const foreign = {
      ...state('awaiting'),
      requestMarker: { ...marker, sessionId: 'session-other' }
    }
    expect(await cancel(foreign, true, request)).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  // One client connection for each case below; a state is recorded against the chat key and client it was reduced for.
  function keyed(key: string, client: unknown) {
    return keyedStructuredState(state('awaiting'), key, client)
  }
  function cancelOn(client: RpcClient, current: StructuredAgentSessionState) {
    return requestMobileStructuredAgentSessionCancel({
      client,
      sessionId: 'session-a',
      sessionKey: 'key-this-host',
      enabled: true,
      stateRef: { current },
      promptCancelSupported: true,
      prompt: { itemId: 'a1', expectedRevision: 1 },
      hostAnswersRepeatedStops: true,
      hostStopsConversation: false,
      inFlight: new Map(),
      onSendError: () => {}
    })
  }

  it('refuses while awaiting when the state read was reduced for another chat key', async () => {
    const request = vi.fn()
    const client = { sendRequest: request } as unknown as RpcClient
    expect(await cancelOn(client, keyed('key-other-host', client))).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it('refuses while awaiting when the same chat key was reduced over another client connection', async () => {
    const request = vi.fn()
    const pressed = { sendRequest: request } as unknown as RpcClient
    const earlier = { sendRequest: vi.fn() } as unknown as RpcClient
    expect(await cancelOn(pressed, keyed('key-this-host', earlier))).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it('control: a state reduced for the pressed chat over the pressed client sends exactly the pressed card', async () => {
    const request = vi.fn(async () => ({
      ok: true,
      result: { ok: true, value: { cancelled: true } }
    }))
    const client = { sendRequest: request } as unknown as RpcClient
    expect(await cancelOn(client, keyed('key-this-host', client))).toBe(true)
    // Exactly one request, through the pressed client, for the pressed chat at its fence.
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(
      'agentSession.cancel',
      expect.objectContaining({
        envelope: expect.objectContaining({ sessionId: 'session-a', expectedRuntimeFence: 1 }),
        turnId: 'turn-1',
        prompt: { itemId: 'a1', expectedRevision: 1 }
      }),
      expect.anything()
    )
  })
})
