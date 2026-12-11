// @vitest-environment happy-dom

import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../shared/agent-session/requests/agent-session-current-requests-capability'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionCurrentRequestsMarker } from '../../../../../shared/agent-session/requests/agent-session-current-requests-wire'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatPaneLifetime } from '../pane/ownership/native-chat-pane-lifetime'
import { getStructuredAgentSessionReadOwner } from '../session/structured/read/structured-agent-session-read-owner'
import { resetStructuredAgentSessionReadOwnersForTests } from '../session/structured/read/structured-agent-session-read-owner-registry'
import { useStructuredAgentSessionMutate } from '../session/structured/writes/use-structured-agent-session-mutate'
import {
  cancelStructuredAgentSessionPrompt,
  structuredPromptCancel,
  type CancelPromptReadState
} from './structured-agent-session-prompt-response'

const promptCancelSupport = vi.hoisted(() => vi.fn<() => Promise<boolean>>())
const callSession = vi.hoisted(() => vi.fn())
const subscribeSession = vi.hoisted(() =>
  vi.fn<
    (
      target: RuntimeClientTarget,
      params: unknown,
      onEvent: (event: AgentSessionSubscribeEvent) => void
    ) => Promise<{ unsubscribe: () => void }>
  >()
)

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  supportsStructuredAgentSessionPromptCancel: promptCancelSupport,
  supportsStructuredAgentSessionQuestionAnswers: vi.fn(async () => true),
  supportsStructuredAgentSessionQuietRepeatedStop: vi.fn(async () => true)
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callSession
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: subscribeSession
}))

const TARGET: RuntimeClientTarget = { kind: 'local' }
const SESSION_ID = 'sess-cancel-1'
const EPOCH = 'epoch-1'
const FENCE = 4

function pendingApproval(revision = 1): AgentJournalRenderItem {
  return {
    itemId: 'approval-1',
    sequence: 2,
    revision,
    observedAt: 1000,
    body: {
      kind: 'approval',
      title: 'Run command',
      description: 'ls',
      detail: 'ls',
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function marker(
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

function awaitingState(overrides: Partial<CancelPromptReadState> = {}): CancelPromptReadState {
  return {
    host: 'local',
    epoch: EPOCH,
    fence: FENCE,
    presented: true,
    items: [pendingApproval()],
    actionablePromptIds: ['approval-1'],
    requestMarker: marker(),
    requestAuthority: undefined,
    currentRequests: undefined,
    ...overrides
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('cancelStructuredAgentSessionPrompt while awaiting request authority', () => {
  beforeEach(() => {
    promptCancelSupport.mockReset()
    callSession.mockReset()
    subscribeSession.mockReset()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  it('sends named prompt Cancel when unchanged and refuses unsupported or failing probes without stopping the turn', async () => {
    const mutate = vi.fn(async () => null)
    const action = { target: TARGET, write: vi.fn(), mutate }

    promptCancelSupport.mockResolvedValueOnce(true)
    const state = awaitingState()
    await cancelStructuredAgentSessionPrompt(
      action,
      'turn-1',
      { itemId: 'approval-1', expectedRevision: 1 },
      () => state
    )
    expect(mutate).toHaveBeenCalledWith('agentSession.cancel', 'agentSession.cancel', {
      turnId: 'turn-1',
      prompt: { itemId: 'approval-1', expectedRevision: 1 }
    })

    mutate.mockClear()
    promptCancelSupport.mockResolvedValueOnce(false)
    const unsupported = await cancelStructuredAgentSessionPrompt(
      action,
      'turn-1',
      { itemId: 'approval-1', expectedRevision: 1 },
      () => state
    )
    expect(unsupported).toBeNull()
    expect(mutate).not.toHaveBeenCalled()

    promptCancelSupport.mockRejectedValueOnce(new Error('probe failed'))
    const errored = await cancelStructuredAgentSessionPrompt(
      action,
      'turn-1',
      { itemId: 'approval-1', expectedRevision: 1 },
      () => state
    )
    expect(errored).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('refuses Cancel if any part of the pressed card identity changes during the capability probe', async () => {
    const variations: [string, Partial<CancelPromptReadState>][] = [
      ['host changed', { host: 'environment:remote-1' }],
      ['epoch changed', { epoch: 'epoch-2' }],
      ['fence changed', { fence: FENCE + 1 }],
      ['presented false', { presented: false }],
      ['marker session changed', { requestMarker: marker({ sessionId: 'other' }) }],
      ['marker owner changed', { requestMarker: marker({ owner: 'pub-1:view-2' }) }],
      ['marker version changed', { requestMarker: marker({ version: 'ver-2' }) }],
      ['authority arrived', { requestAuthority: marker(), currentRequests: [pendingApproval()] }],
      ['card revision changed', { items: [pendingApproval(2)] }],
      ['card no longer actionable', { actionablePromptIds: [] }]
    ]

    for (const [label, delta] of variations) {
      const probe = deferred<boolean>()
      promptCancelSupport.mockReturnValueOnce(probe.promise)
      const mutate = vi.fn(async () => null)
      let current = awaitingState()

      const pending = cancelStructuredAgentSessionPrompt(
        { target: TARGET, write: vi.fn(), mutate },
        'turn-1',
        { itemId: 'approval-1', expectedRevision: 1 },
        () => current
      )
      current = awaitingState(delta)
      probe.resolve(true)
      const result = await pending

      expect(result, label).toBeNull()
      expect(mutate, label).not.toHaveBeenCalled()
    }
  })
})

describe('structuredPromptCancel with NativeChatPaneLifetime and read owner', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    promptCancelSupport.mockReset()
    callSession.mockReset()
    subscribeSession.mockReset()
    resetStructuredAgentSessionReadOwnersForTests()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  async function seedAwaitingReadOwner(sessionId: string) {
    let emitStream!: (event: AgentSessionSubscribeEvent) => void
    callSession.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'agentSession.history') {
        return {
          ok: true,
          page: {
            epoch: EPOCH,
            fence: FENCE,
            items: [pendingApproval()],
            submissions: [],
            hasOlder: false,
            window: {
              oldest: { epoch: EPOCH, sequence: 2 },
              newest: { epoch: EPOCH, sequence: 2 },
              nextCursor: null
            },
            actionablePromptIds: ['approval-1']
          }
        }
      }
      if (method === 'agentSession.currentRequests') {
        return new Promise(() => {})
      }
      return { ok: true, value: {} }
    })
    subscribeSession.mockImplementation(async (_target, _params, onEvent) => {
      emitStream = onEvent
      return { unsubscribe: () => {} }
    })
    const owner = getStructuredAgentSessionReadOwner(sessionId, TARGET)
    const deactivate = owner.activate({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read owner only reads settings from getState in this test.
      getState: () => ({ settings: {} }) as never,
      showsReplyText: true,
      subscribeRetryNow: () => () => {}
    })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    emitStream({
      type: 'batch',
      sessionId,
      fence: FENCE,
      batch: {
        cursor: { epoch: EPOCH, sequence: 2 },
        items: [],
        removedItemIds: [],
        submissions: []
      },
      currentRequests: marker({ sessionId })
    })
    return { owner, deactivate }
  }

  function Harness({
    sessionId,
    onCancelReady
  }: {
    sessionId: string
    onCancelReady: (cancel: ReturnType<typeof structuredPromptCancel>) => void
  }) {
    const stateRef = useRef({ fence: FENCE })
    const { admit, capturePresentation } = useStructuredAgentSessionMutate({
      sessionId,
      target: TARGET,
      stateRef,
      enabled: true
    })
    onCancelReady(structuredPromptCancel({ admit, sessionId, target: TARGET, capturePresentation }))
    return null
  }

  it('allows hidden panes, and aborts Cancel on conversation swap or pane unmount during the probe', async () => {
    const { owner, deactivate } = await seedAwaitingReadOwner(SESSION_ID)
    expect(owner.getSnapshot().state.requestMarker?.version).toBe('ver-1')
    expect(owner.getSnapshot().state.requestAuthority).toBeUndefined()

    const cancelCalls = () =>
      callSession.mock.calls.filter((call) => call[1] === 'agentSession.cancel')

    let cancelFn!: ReturnType<typeof structuredPromptCancel>
    act(() => {
      root.render(
        <NativeChatPaneLifetime isVisible conversationKey={`local:${SESSION_ID}`}>
          <Harness sessionId={SESSION_ID} onCancelReady={(fn) => (cancelFn = fn)} />
        </NativeChatPaneLifetime>
      )
    })

    // Hiding the pane does not end the visit: Cancel still sends.
    const probeHidden = deferred<boolean>()
    promptCancelSupport.mockReturnValueOnce(probeHidden.promise)
    const hiddenPromise = cancelFn('turn-1', { itemId: 'approval-1', expectedRevision: 1 })
    act(() => {
      root.render(
        <NativeChatPaneLifetime isVisible={false} conversationKey={`local:${SESSION_ID}`}>
          <Harness sessionId={SESSION_ID} onCancelReady={(fn) => (cancelFn = fn)} />
        </NativeChatPaneLifetime>
      )
    })
    probeHidden.resolve(true)
    await hiddenPromise
    expect(cancelCalls()).toHaveLength(1)

    // Swapping the slot to another conversation during the probe aborts Cancel.
    const probeSwap = deferred<boolean>()
    promptCancelSupport.mockReturnValueOnce(probeSwap.promise)
    const swapPromise = cancelFn('turn-1', { itemId: 'approval-1', expectedRevision: 1 })
    act(() => {
      root.render(
        <NativeChatPaneLifetime isVisible conversationKey="local:sess-other">
          <Harness sessionId="sess-other" onCancelReady={(fn) => (cancelFn = fn)} />
        </NativeChatPaneLifetime>
      )
    })
    probeSwap.resolve(true)
    await swapPromise
    expect(cancelCalls()).toHaveLength(1)

    // Re-mount on SESSION_ID and unmount the pane during the probe: aborts Cancel in the unmount commit.
    act(() => {
      root.render(
        <NativeChatPaneLifetime isVisible conversationKey={`local:${SESSION_ID}`}>
          <Harness sessionId={SESSION_ID} onCancelReady={(fn) => (cancelFn = fn)} />
        </NativeChatPaneLifetime>
      )
    })
    const probeUnmount = deferred<boolean>()
    promptCancelSupport.mockReturnValueOnce(probeUnmount.promise)
    const unmountPromise = cancelFn('turn-1', { itemId: 'approval-1', expectedRevision: 1 })
    act(() => {
      root.render(null)
    })
    probeUnmount.resolve(true)
    await unmountPromise
    expect(cancelCalls()).toHaveLength(1)

    deactivate()
  })
})
