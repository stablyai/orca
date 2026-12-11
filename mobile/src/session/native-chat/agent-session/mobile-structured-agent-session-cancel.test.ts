import { describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../src/shared/agent-session/requests/agent-session-current-requests-capability'
import type { AgentJournalRenderItem } from '../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionCurrentRequestsMarker } from '../../../../../src/shared/agent-session/requests/agent-session-current-requests-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  keyedStructuredState,
  reduceStructuredChatState,
  storedStructuredAgentSessionState
} from '../transcript/persistence/mobile-native-chat-transcript-writer'
import { requestMobileStructuredAgentSessionCancel } from './mobile-structured-agent-session-cancel'

const SESSION_ID = 'sess-mobile-1'
const SESSION_KEY = 'host-1:claude:sess-mobile-1'
const EPOCH = 'epoch-1'
const FENCE = 3

function makeClient() {
  const sendRequest = vi.fn(async () => ({ ok: true as const, result: { ok: true, value: {} } }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cancel tests only exercise sendRequest.
  const client = { sendRequest } as unknown as RpcClient
  return { client, sendRequest }
}

function pendingApproval(revision = 1): AgentJournalRenderItem {
  return {
    itemId: 'approval-1',
    sequence: 2,
    revision,
    observedAt: 1000,
    body: {
      kind: 'approval',
      title: 'Run command',
      description: 'git status',
      detail: 'git status',
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function makeMarker(
  overrides: Partial<AgentSessionCurrentRequestsMarker> = {}
): AgentSessionCurrentRequestsMarker {
  return {
    contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
    sessionId: SESSION_ID,
    epoch: EPOCH,
    publisher: 'pub-1',
    revision: 1,
    owner: 'pub-1:view-1',
    version: 'ver-1',
    ...overrides
  }
}

function awaitingState(
  client: RpcClient,
  key = SESSION_KEY,
  overrides: Partial<StructuredAgentSessionState> = {}
): StructuredAgentSessionState {
  return keyedStructuredState(
    {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      epoch: EPOCH,
      fence: FENCE,
      status: 'ready',
      items: [pendingApproval()],
      actionablePromptIds: ['approval-1'],
      latestTurn: { turnId: 'turn-1', state: 'running', startedAt: 1000 },
      requestMarker: makeMarker(),
      requestAuthority: undefined,
      currentRequests: undefined,
      ...overrides
    },
    key,
    client
  )
}

describe('mobile Cancel safety and disk-restored row provenance', () => {
  it('never retains disk-restored rows across the first marker until a host page replaces them', () => {
    const stored = storedStructuredAgentSessionState({
      kind: 'structured',
      savedAt: 500,
      journal: {
        epoch: EPOCH,
        cursor: { epoch: EPOCH, sequence: 2 },
        fence: FENCE,
        items: [pendingApproval()],
        submissions: [],
        hasOlder: false
      }
    })

    // First frame markerless keeps disk provenance; later first marker still clears currentRequests.
    const afterMarkerless = reduceStructuredChatState(
      stored,
      {
        type: 'event',
        opensSubscription: true,
        event: {
          type: 'batch',
          sessionId: SESSION_ID,
          fence: FENCE,
          batch: {
            cursor: { epoch: EPOCH, sequence: 2 },
            items: [],
            removedItemIds: [],
            submissions: []
          },
          actionablePromptIds: ['approval-1']
        }
      },
      1000
    )
    const afterMarker = reduceStructuredChatState(
      afterMarkerless,
      {
        type: 'event',
        event: {
          type: 'batch',
          sessionId: SESSION_ID,
          fence: FENCE,
          batch: {
            cursor: { epoch: EPOCH, sequence: 2 },
            items: [],
            removedItemIds: [],
            submissions: []
          },
          currentRequests: makeMarker()
        }
      },
      1001
    )
    expect(afterMarker.currentRequests).toEqual([])
  })

  it('sends named Cancel only when capability, session, key, client, and pending card revision all match', async () => {
    const { client, sendRequest } = makeClient()
    const onSendError = vi.fn()

    const ok = await requestMobileStructuredAgentSessionCancel({
      client,
      sessionId: SESSION_ID,
      sessionKey: SESSION_KEY,
      enabled: true,
      stateRef: { current: awaitingState(client) },
      promptCancelSupported: true,
      prompt: { itemId: 'approval-1', expectedRevision: 1 },
      hostAnswersRepeatedStops: true,
      hostStopsConversation: true,
      inFlight: new Map(),
      onSendError
    })
    expect(ok).toBe(true)
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest.mock.calls[0]?.[0]).toBe('agentSession.cancel')
    expect(sendRequest.mock.calls[0]?.[1]).toMatchObject({
      turnId: 'turn-1',
      prompt: { itemId: 'approval-1', expectedRevision: 1 }
    })

    // Refuses unsupported capability, wrong sessionKey, wrong client, wrong marker session, or stale revision.
    const other = makeClient()
    const refusals = [
      { promptCancelSupported: false, state: awaitingState(client) },
      { promptCancelSupported: null, state: awaitingState(client) },
      { promptCancelSupported: true, state: awaitingState(client, 'host-1:claude:other') },
      { promptCancelSupported: true, state: awaitingState(other.client, SESSION_KEY) },
      {
        promptCancelSupported: true,
        state: awaitingState(client, SESSION_KEY, {
          requestMarker: makeMarker({ sessionId: 'other' })
        })
      },
      {
        promptCancelSupported: true,
        state: awaitingState(client, SESSION_KEY, { items: [pendingApproval(2)] })
      }
    ]

    for (const scenario of refusals) {
      sendRequest.mockClear()
      onSendError.mockClear()
      const sent = await requestMobileStructuredAgentSessionCancel({
        client,
        sessionId: SESSION_ID,
        sessionKey: SESSION_KEY,
        enabled: true,
        stateRef: { current: scenario.state },
        promptCancelSupported: scenario.promptCancelSupported,
        prompt: { itemId: 'approval-1', expectedRevision: 1 },
        hostAnswersRepeatedStops: true,
        hostStopsConversation: true,
        inFlight: new Map(),
        onSendError
      })
      expect(sent).toBe(false)
      expect(sendRequest).not.toHaveBeenCalled()
      expect(onSendError).toHaveBeenCalledWith('Stop not sent')
    }
  })
})
