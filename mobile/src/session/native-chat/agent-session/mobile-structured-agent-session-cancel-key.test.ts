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

const unsent = () =>
  vi.fn(async () => {
    throw new Error('not connected in this test')
  })

describe('mobile Cancel reads only a state reduced for the pressed chat', () => {
  it('refuses while awaiting when the state read was reduced for another chat key', async () => {
    const request = vi.fn()
    const current = keyedStructuredState(state('awaiting'), 'key-other-host')
    const sent = await requestMobileStructuredAgentSessionCancel({
      client: { sendRequest: request } as unknown as RpcClient,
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
    expect(sent).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it('control: the same state keyed for the pressed chat sends the prompt cancel', async () => {
    const request = unsent()
    const current = keyedStructuredState(state('awaiting'), 'key-this-host')
    await requestMobileStructuredAgentSessionCancel({
      client: { sendRequest: request } as unknown as RpcClient,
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
    expect(request).toHaveBeenCalled()
  })
})
