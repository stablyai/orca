import { describe, expect, it, vi } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionComposerOptions } from '#shared/agent-session/view/structured-agent-session-composer'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../../transport/rpc/rpc-wire-types'
import {
  createMobileStructuredCommandDispatcher,
  dispatchMobileStructuredCommand
} from './mobile-structured-composer-command'
import {
  buildMobileStructuredClearHolds,
  canConfirmMobileBotHomeClear,
  hasClearableBotHomeConversation,
  isMobileBotHomeChatTab,
  resolveMobileBotHomeClearConfirmSessionId,
  resolveMobileBotHomeClearState,
  runSingleFlightMobileBotHomeClear
} from './mobile-bot-home-clear'

type MobileBotHomeClearStateInput = Parameters<typeof resolveMobileBotHomeClearState>[0]

type CapturedRpcCall = {
  method: string
  params: unknown
}

function makeMessageItem(sequence: number, text: string): AgentJournalRenderItem {
  return {
    itemId: `item-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence * 1000,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }
  }
}

function makeContextClearItem(sequence: number): AgentJournalRenderItem {
  return {
    itemId: `clear-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence * 1000,
    body: {
      kind: 'status',
      text: 'Context cleared',
      contextClear: {
        clearedAt: sequence * 1000,
        afterFence: 1,
        operationId: `op-${sequence}`
      }
    }
  }
}

function makeBaseStateInput(
  overrides: Partial<MobileBotHomeClearStateInput> = {}
): MobileBotHomeClearStateInput {
  return {
    routeBot: { chatSessionId: 'home-session-1', paused: false },
    tab: { type: 'agent-session', sessionId: 'home-session-1' },
    showNativeChat: true,
    connected: true,
    hasClient: true,
    ready: true,
    supportsClear: true,
    hasConversation: true,
    inFlight: false,
    clearing: false,
    holds: {
      working: false,
      prompt: false,
      backgroundTasksRunning: false,
      sending: false,
      rewindInFlight: false
    },
    ...overrides
  }
}

function makeFakeRpcClient(
  handler: (method: string, params: unknown) => Promise<RpcResponse>,
  state: 'connected' | 'disconnected' = 'connected'
): { client: RpcClient; calls: CapturedRpcCall[] } {
  const calls: CapturedRpcCall[] = []
  const client: RpcClient = {
    sendRequest: (method, params) => {
      calls.push({ method, params })
      return handler(method, params)
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1_700_000_000_000,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { client, calls }
}

function makeComposerController(
  overrides: Partial<StructuredAgentSessionComposerOptions> = {}
): StructuredAgentSessionComposerOptions {
  return {
    agent: 'claude',
    snapshot: [],
    invokeAction: async () => false,
    setOption: async () => false,
    conversationCommands: ['clear'],
    ...overrides
  }
}

function makeClearCompletedResponse(runtimeFence = 7): RpcResponse {
  return {
    id: 'req-clear-1',
    ok: true,
    result: {
      ok: true,
      fence: runtimeFence,
      value: {
        command: 'clear',
        runtimeFence,
        operationId: 'op-clear-1',
        callerKey: 'mobile',
        phase: 'committed',
        state: 'completed'
      }
    }
  }
}

describe('mobile bot Home Chat clear visibility and scoping', () => {
  it('shows clear only for the viewer own Bot Home Chat', () => {
    expect(
      isMobileBotHomeChatTab({
        routeBot: { chatSessionId: 'home-1' },
        tab: { type: 'agent-session', sessionId: 'home-1' },
        showNativeChat: true
      })
    ).toBe(true)

    expect(
      resolveMobileBotHomeClearState(
        makeBaseStateInput({
          routeBot: { chatSessionId: 'home-1', paused: false },
          tab: { type: 'agent-session', sessionId: 'home-1' }
        })
      )
    ).toEqual({
      visible: true,
      disabled: false,
      busy: false,
      disabledReason: null
    })
  })

  it('hides clear for ordinary workspace chats, bot side chats, group member sessions, non-chat tabs, and hidden chat views', () => {
    const cases: MobileBotHomeClearStateInput[] = [
      // Ordinary workspace structured chat (no routeBot)
      makeBaseStateInput({ routeBot: null }),
      // Bot side chat (sessionId differs from bot.chatSessionId)
      makeBaseStateInput({
        routeBot: { chatSessionId: 'home-1', paused: false },
        tab: { type: 'agent-session', sessionId: 'side-chat-2' }
      }),
      // Bot with no Home session yet
      makeBaseStateInput({
        routeBot: { chatSessionId: null, paused: false },
        tab: { type: 'agent-session', sessionId: 'side-chat-2' }
      }),
      // Bot group member session (even if sessionId matched defensively)
      makeBaseStateInput({
        routeBot: { chatSessionId: 'bot-group-member-group-1-bot-1', paused: false },
        tab: { type: 'agent-session', sessionId: 'bot-group-member-group-1-bot-1' }
      }),
      // Non-structured tabs on the bot route
      makeBaseStateInput({ tab: { type: 'terminal' } }),
      makeBaseStateInput({ tab: { type: 'markdown' } }),
      makeBaseStateInput({ tab: { type: 'file' } }),
      makeBaseStateInput({ tab: { type: 'browser' } }),
      makeBaseStateInput({ tab: null }),
      // Native chat surface not currently shown
      makeBaseStateInput({ showNativeChat: false })
    ]

    for (const input of cases) {
      expect(resolveMobileBotHomeClearState(input)).toEqual({
        visible: false,
        disabled: true,
        busy: false,
        disabledReason: null
      })
    }
  })
})

describe('mobile bot Home Chat clear eligibility and disabled states', () => {
  it('treats empty and freshly cleared chats as having nothing to clear, and re-enables once new messages arrive', () => {
    expect(hasClearableBotHomeConversation([], [], false)).toBe(false)
    expect(hasClearableBotHomeConversation([makeMessageItem(1, 'hello')], [], false)).toBe(true)
    expect(hasClearableBotHomeConversation([], [], true)).toBe(true)

    const clearedOnly = [makeMessageItem(1, 'old'), makeContextClearItem(2)]
    expect(hasClearableBotHomeConversation(clearedOnly, [], true)).toBe(false)

    const messageAfterClear = [...clearedOnly, makeMessageItem(3, 'new')]
    expect(hasClearableBotHomeConversation(messageAfterClear, [], false)).toBe(true)

    const submissionBeforeClear = [{ acceptedSequence: 1 }]
    const submissionAfterClear = [{ acceptedSequence: 3 }]
    expect(hasClearableBotHomeConversation(clearedOnly, submissionBeforeClear, false)).toBe(false)
    expect(hasClearableBotHomeConversation(clearedOnly, submissionAfterClear, false)).toBe(true)
  })

  it('disables clear with accurate reasons across all /clear guards', () => {
    expect(resolveMobileBotHomeClearState(makeBaseStateInput({ inFlight: true }))).toEqual({
      visible: true,
      disabled: true,
      busy: true,
      disabledReason: 'clearing'
    })

    expect(resolveMobileBotHomeClearState(makeBaseStateInput({ clearing: true }))).toEqual({
      visible: true,
      disabled: true,
      busy: true,
      disabledReason: 'clearing'
    })

    expect(resolveMobileBotHomeClearState(makeBaseStateInput({ connected: false }))).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'offline'
    })

    expect(resolveMobileBotHomeClearState(makeBaseStateInput({ hasClient: false }))).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'offline'
    })

    expect(
      resolveMobileBotHomeClearState(
        makeBaseStateInput({ routeBot: { chatSessionId: 'home-session-1', paused: true } })
      )
    ).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'paused'
    })

    expect(resolveMobileBotHomeClearState(makeBaseStateInput({ ready: false }))).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'loading'
    })

    expect(resolveMobileBotHomeClearState(makeBaseStateInput({ supportsClear: false }))).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'unsupported'
    })

    expect(
      resolveMobileBotHomeClearState(
        makeBaseStateInput({
          holds: {
            working: false,
            prompt: false,
            backgroundTasksRunning: false,
            sending: false,
            rewindInFlight: true
          }
        })
      )
    ).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'background'
    })

    expect(
      resolveMobileBotHomeClearState(
        makeBaseStateInput({
          holds: {
            working: false,
            prompt: false,
            backgroundTasksRunning: true,
            sending: false,
            rewindInFlight: false
          }
        })
      )
    ).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'background'
    })

    expect(
      resolveMobileBotHomeClearState(
        makeBaseStateInput({
          holds: {
            working: false,
            prompt: true,
            backgroundTasksRunning: false,
            sending: false,
            rewindInFlight: false
          }
        })
      )
    ).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'prompt'
    })

    expect(
      resolveMobileBotHomeClearState(
        makeBaseStateInput({
          holds: {
            working: true,
            prompt: false,
            backgroundTasksRunning: false,
            sending: false,
            rewindInFlight: false
          }
        })
      )
    ).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'working'
    })

    expect(
      resolveMobileBotHomeClearState(
        makeBaseStateInput({
          holds: {
            working: false,
            prompt: false,
            backgroundTasksRunning: false,
            sending: true,
            rewindInFlight: false
          }
        })
      )
    ).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'sending'
    })

    expect(resolveMobileBotHomeClearState(makeBaseStateInput({ hasConversation: false }))).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'empty'
    })
  })

  it('disables clear during pending rewind even when all other holds are idle and re-enables once rewind settles', () => {
    const whileRewinding = resolveMobileBotHomeClearState(
      makeBaseStateInput({
        holds: buildMobileStructuredClearHolds({
          working: false,
          promptPending: false,
          backgroundTasksRunning: false,
          isSending: false,
          rewindInFlight: true
        })
      })
    )
    expect(whileRewinding).toEqual({
      visible: true,
      disabled: true,
      busy: false,
      disabledReason: 'background'
    })

    const afterRewind = resolveMobileBotHomeClearState(
      makeBaseStateInput({
        holds: buildMobileStructuredClearHolds({
          working: false,
          promptPending: false,
          backgroundTasksRunning: false,
          isSending: false,
          rewindInFlight: false
        })
      })
    )
    expect(afterRewind).toEqual({
      visible: true,
      disabled: false,
      busy: false,
      disabledReason: null
    })
  })

  it('dismisses pending confirmation when the bot is paused, does not reopen on resume, blocks paused confirm, and preserves transient confirm notices', () => {
    const activeState = resolveMobileBotHomeClearState(makeBaseStateInput())
    const pausedState = resolveMobileBotHomeClearState(
      makeBaseStateInput({ routeBot: { chatSessionId: 'home-session-1', paused: true } })
    )
    const offlineState = resolveMobileBotHomeClearState(makeBaseStateInput({ connected: false }))
    const offlinePausedState = resolveMobileBotHomeClearState(
      makeBaseStateInput({
        connected: false,
        routeBot: { chatSessionId: 'home-session-1', paused: true }
      })
    )
    const workingState = resolveMobileBotHomeClearState(
      makeBaseStateInput({
        holds: {
          working: true,
          prompt: false,
          backgroundTasksRunning: false,
          sending: false,
          rewindInFlight: false
        }
      })
    )

    // Confirmation is visible while active and unpaused.
    let confirmingSessionId: string | null = 'home-session-1'
    confirmingSessionId = resolveMobileBotHomeClearConfirmSessionId({
      confirmingSessionId,
      activeSessionId: 'home-session-1',
      state: activeState,
      botPaused: false
    })
    expect(confirmingSessionId).toBe('home-session-1')

    // Pausing the bot immediately dismisses the confirmation.
    confirmingSessionId = resolveMobileBotHomeClearConfirmSessionId({
      confirmingSessionId,
      activeSessionId: 'home-session-1',
      state: pausedState,
      botPaused: true
    })
    expect(confirmingSessionId).toBeNull()

    // Later unpausing the bot does not silently reopen the dismissed confirmation.
    confirmingSessionId = resolveMobileBotHomeClearConfirmSessionId({
      confirmingSessionId,
      activeSessionId: 'home-session-1',
      state: activeState,
      botPaused: false
    })
    expect(confirmingSessionId).toBeNull()

    // Pausing while offline also dismisses confirmation and blocks confirm dispatch.
    expect(
      resolveMobileBotHomeClearConfirmSessionId({
        confirmingSessionId: 'home-session-1',
        activeSessionId: 'home-session-1',
        state: offlinePausedState,
        botPaused: true
      })
    ).toBeNull()
    expect(canConfirmMobileBotHomeClear(pausedState, true)).toBe(false)
    expect(canConfirmMobileBotHomeClear(pausedState, false)).toBe(false)
    expect(canConfirmMobileBotHomeClear(offlinePausedState, true)).toBe(false)

    // Confirming under transient non-paused disabled reasons still proceeds so clear() surfaces its error/notice.
    expect(
      resolveMobileBotHomeClearConfirmSessionId({
        confirmingSessionId: 'home-session-1',
        activeSessionId: 'home-session-1',
        state: offlineState,
        botPaused: false
      })
    ).toBe('home-session-1')
    expect(canConfirmMobileBotHomeClear(offlineState, false)).toBe(true)
    expect(canConfirmMobileBotHomeClear(workingState, false)).toBe(true)
    expect(canConfirmMobileBotHomeClear(activeState, false)).toBe(true)
  })
})

describe('mobile bot Home Chat clear /clear parity, single-flight concurrency, and error recovery', () => {
  it('dispatches the exact same agentSession.conversationCommand RPC as submitting /clear', async () => {
    const buttonRpc = makeFakeRpcClient(async () => makeClearCompletedResponse(7))
    const slashRpc = makeFakeRpcClient(async () => makeClearCompletedResponse(7))
    const state = {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      fence: 7,
      status: 'ready' as const,
      items: [makeMessageItem(1, 'hello')]
    }
    const buttonInFlight = { current: false }
    const buttonPending = { current: false }
    const slashPending = { current: false }
    const onClearSentButton = vi.fn(() => () => {})
    const onClearSentSlash = vi.fn(() => () => {})
    const onError = vi.fn()
    const inFlightTransitions: boolean[] = []

    const buttonOutcome = await runSingleFlightMobileBotHomeClear({
      client: buttonRpc.client,
      sessionId: 'home-session-1',
      enabled: true,
      fence: 7,
      inFlightRef: buttonInFlight,
      onInFlightChange: (active) => inFlightTransitions.push(active),
      admitsSend: () => true,
      onError,
      dispatchCommand: createMobileStructuredCommandDispatcher({
        client: buttonRpc.client,
        sessionId: 'home-session-1',
        stateRef: { current: state },
        queueSendsNext: false,
        commandsWait: false,
        commandPending: buttonPending,
        sendsOut: { sending: () => false },
        controller: makeComposerController(),
        agentName: 'Claude',
        onError,
        onClearSent: onClearSentButton
      })
    })

    const slashOutcome = await dispatchMobileStructuredCommand({
      text: '/clear',
      hasAttachments: false,
      client: slashRpc.client,
      sessionId: 'home-session-1',
      fence: 7,
      pending: slashPending,
      controller: makeComposerController(),
      agentName: 'Claude',
      holds: () => ({
        working: false,
        prompt: false,
        background: false,
        backgroundTasksRunning: false,
        sending: false
      }),
      startFailures: () => [],
      waitsInLine: () => false,
      onError,
      onClearSent: onClearSentSlash,
      timeoutMs: 15_000
    })

    expect(buttonOutcome).toBe('accepted')
    expect(slashOutcome).toBe('accepted')
    expect(inFlightTransitions).toEqual([true, false])
    expect(buttonInFlight.current).toBe(false)
    expect(buttonPending.current).toBe(false)
    expect(onClearSentButton).toHaveBeenCalledTimes(1)
    expect(onClearSentSlash).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()

    expect(buttonRpc.calls).toHaveLength(1)
    expect(slashRpc.calls).toHaveLength(1)
    expect(buttonRpc.calls[0]?.method).toBe('agentSession.conversationCommand')
    expect(buttonRpc.calls[0]?.method).toBe(slashRpc.calls[0]?.method)
    expect(buttonRpc.calls[0]?.params).toMatchObject({
      command: 'clear',
      envelope: {
        sessionId: 'home-session-1',
        expectedRuntimeFence: 7
      }
    })
    expect(slashRpc.calls[0]?.params).toMatchObject({
      command: 'clear',
      envelope: {
        sessionId: 'home-session-1',
        expectedRuntimeFence: 7
      }
    })
  })

  it('prevents concurrent or double taps from dispatching more than one clear RPC', async () => {
    let resolveRpc!: (response: RpcResponse) => void
    const pendingRpc = new Promise<RpcResponse>((resolve) => {
      resolveRpc = resolve
    })
    const { client, calls } = makeFakeRpcClient(() => pendingRpc)
    const state = {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      fence: 4,
      status: 'ready' as const,
      items: [makeMessageItem(1, 'hello')]
    }
    const inFlightRef = { current: false }
    const commandPending = { current: false }
    const onError = vi.fn()
    const inFlightTransitions: boolean[] = []
    const dispatchCommand = createMobileStructuredCommandDispatcher({
      client,
      sessionId: 'home-session-1',
      stateRef: { current: state },
      queueSendsNext: false,
      commandsWait: false,
      commandPending,
      sendsOut: { sending: () => false },
      controller: makeComposerController(),
      agentName: 'Claude',
      onError,
      onClearSent: () => () => {}
    })

    const first = runSingleFlightMobileBotHomeClear({
      client,
      sessionId: 'home-session-1',
      enabled: true,
      fence: 4,
      inFlightRef,
      onInFlightChange: (active) => inFlightTransitions.push(active),
      admitsSend: () => true,
      onError,
      dispatchCommand
    })
    const second = runSingleFlightMobileBotHomeClear({
      client,
      sessionId: 'home-session-1',
      enabled: true,
      fence: 4,
      inFlightRef,
      onInFlightChange: (active) => inFlightTransitions.push(active),
      admitsSend: () => true,
      onError,
      dispatchCommand
    })

    expect(await second).toBe('rejected')
    expect(calls).toHaveLength(1)
    expect(inFlightRef.current).toBe(true)

    resolveRpc(makeClearCompletedResponse(4))
    expect(await first).toBe('accepted')
    expect(inFlightRef.current).toBe(false)
    expect(inFlightTransitions).toEqual([true, false])
    expect(onError).not.toHaveBeenCalled()
  })

  it('resets in-flight state, restores hidden rows, surfaces errors, and allows retry after RPC failure', async () => {
    let attempt = 0
    const { client, calls } = makeFakeRpcClient(async () => {
      attempt += 1
      if (attempt === 1) {
        return {
          id: 'req-clear-fail-1',
          ok: false,
          error: { code: 'internal_error', message: 'host failed to clear' }
        }
      }
      return makeClearCompletedResponse(9)
    })
    const state = {
      ...EMPTY_STRUCTURED_AGENT_SESSION,
      fence: 9,
      status: 'ready' as const,
      items: [makeMessageItem(1, 'hello')]
    }
    const inFlightRef = { current: false }
    const commandPending = { current: false }
    const restoreClear = vi.fn()
    const onError = vi.fn()
    const inFlightTransitions: boolean[] = []
    const dispatchCommand = createMobileStructuredCommandDispatcher({
      client,
      sessionId: 'home-session-1',
      stateRef: { current: state },
      queueSendsNext: false,
      commandsWait: false,
      commandPending,
      sendsOut: { sending: () => false },
      controller: makeComposerController(),
      agentName: 'Claude',
      onError,
      onClearSent: () => restoreClear
    })

    const failedOutcome = await runSingleFlightMobileBotHomeClear({
      client,
      sessionId: 'home-session-1',
      enabled: true,
      fence: 9,
      inFlightRef,
      onInFlightChange: (active) => inFlightTransitions.push(active),
      admitsSend: () => true,
      onError,
      dispatchCommand
    })

    expect(failedOutcome).toBe('unknown')
    expect(inFlightRef.current).toBe(false)
    expect(commandPending.current).toBe(false)
    expect(restoreClear).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)

    // Retry succeeds cleanly because in-flight state was reset
    const retryOutcome = await runSingleFlightMobileBotHomeClear({
      client,
      sessionId: 'home-session-1',
      enabled: true,
      fence: 9,
      inFlightRef,
      onInFlightChange: (active) => inFlightTransitions.push(active),
      admitsSend: () => true,
      onError,
      dispatchCommand
    })

    expect(retryOutcome).toBe('accepted')
    expect(calls).toHaveLength(2)
    expect(inFlightRef.current).toBe(false)
    expect(inFlightTransitions).toEqual([true, false, true, false])
  })

  it('resets in-flight state and surfaces error if dispatcher rejects unexpectedly, and refuses when disconnected or rewind is active', async () => {
    const inFlightRef = { current: false }
    const onError = vi.fn()
    const transitions: boolean[] = []
    const { client: connectedClient } = makeFakeRpcClient(async () => makeClearCompletedResponse())
    const { client: offlineClient } = makeFakeRpcClient(
      async () => makeClearCompletedResponse(),
      'disconnected'
    )

    // Unexpected throw resets in-flight cleanly and reports error
    const thrown = await runSingleFlightMobileBotHomeClear({
      client: connectedClient,
      sessionId: 'home-session-1',
      enabled: true,
      fence: 3,
      inFlightRef,
      onInFlightChange: (active) => transitions.push(active),
      admitsSend: () => true,
      onError,
      dispatchCommand: async () => {
        throw new Error('boom')
      }
    })
    expect(thrown).toBe('rejected')
    expect(inFlightRef.current).toBe(false)
    expect(transitions).toEqual([true, false])
    expect(onError).toHaveBeenCalledTimes(1)

    // Rewind in-flight blocks before dispatching
    onError.mockClear()
    const dispatchSpy = vi.fn(async () => 'accepted' as const)
    const blockedByRewind = await runSingleFlightMobileBotHomeClear({
      client: connectedClient,
      sessionId: 'home-session-1',
      enabled: true,
      fence: 3,
      inFlightRef,
      onInFlightChange: () => {},
      admitsSend: () => false,
      onError,
      dispatchCommand: dispatchSpy
    })
    expect(blockedByRewind).toBe('rejected')
    expect(dispatchSpy).not.toHaveBeenCalled()

    // Disconnected / missing fence surfaces exact send error without dispatching
    const offlineOutcome = await runSingleFlightMobileBotHomeClear({
      client: offlineClient,
      sessionId: 'home-session-1',
      enabled: false,
      fence: null,
      inFlightRef,
      onInFlightChange: () => {},
      admitsSend: () => true,
      onError,
      dispatchCommand: dispatchSpy
    })
    expect(offlineOutcome).toBe('rejected')
    expect(dispatchSpy).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith('Message not sent (disconnected)')
  })
})
