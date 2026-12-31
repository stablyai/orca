// @vitest-environment happy-dom
import { useMemo } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog } from '#shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { structuredAgentSessionPermissionDescriptor } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'
import type { StructuredAgentSessionOptionState } from '#shared/agent-session/options/structured-agent-session-options'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import { resolveHarnessSwitchCurrent } from './session/options/structured/native-chat-harness-switch-rpc'
import { useStructuredAgentSessionOptionState } from './session/options/structured/use-structured-agent-session-option-state'
import {
  resolveStructuredSessionActiveAgent,
  useNativeChatStructuredSessionController
} from './use-native-chat-structured-session-controller'

const mocks = vi.hoisted(
  (): {
    statusListeners: Set<{ onEvent: (event: AgentSessionStatusEvent) => void; onClose: () => void }>
    optionsReply: ReturnType<typeof vi.fn<() => Promise<AgentSessionOptionsResult>>>
    fence: number | null
    latestOption: {
      optionState: StructuredAgentSessionOptionState
      optionView: ReturnType<typeof useStructuredAgentSessionOptionState>['optionView']
    } | null
  } => ({
    statusListeners: new Set(),
    optionsReply: vi.fn<() => Promise<AgentSessionOptionsResult>>(),
    fence: 4,
    latestOption: null
  })
)

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const PROVISIONAL_LAUNCH: ReturnType<typeof useNativeChatProvisionalLaunch> = {
  lifecycle: null,
  launch: undefined,
  failure: null,
  retry: () => {},
  starting: false,
  sendThroughLaunch: () => false,
  transportEnabled: true
}

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: (
    _target: unknown,
    onEvent: (event: AgentSessionStatusEvent) => void,
    _onError: (error: unknown) => void,
    onClose: () => void
  ) => {
    const entry = { onEvent, onClose }
    mocks.statusListeners.add(entry)
    return Promise.resolve({ unsubscribe: () => mocks.statusListeners.delete(entry) })
  }
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (_target: unknown, method: string) => {
    if (method === 'agentSession.options') {
      return mocks.optionsReply()
    }
    throw new Error(`Unexpected call: ${method}`)
  }
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapability: () => true,
  useStructuredAgentSessionOwnPermissionState: () => 'supported',
  structuredAgentSessionHostKey: () => 'local'
}))
vi.mock('@/runtime/native-chat/agent-catalogs/host-structured-agents', () => ({
  readRegisteredAgentPermissionModes: () => undefined
}))
vi.mock('@/runtime/native-chat/agent-catalogs/chat-provider-agents', () => ({
  useHostStructuredAgentsVersion: () => 0
}))
vi.mock('@/lib/bots/workspaces/bot-workspace', () => ({ useBotForChat: () => null }))
vi.mock('@/lib/agent-session/tab-identity/native-chat-visual-owner', () => ({
  useNativeChatTabVisualOwner: () => null
}))
vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreKey: () => false }))
vi.mock('./messages/actions/use-native-chat-rewind-host', () => ({
  useNativeChatRewindHost: () => ({ rewindHost: undefined, focusComposer: () => {} })
}))
vi.mock('./prompts/native-chat-question-answer-draft', () => ({
  useNativeChatQuestionAnswerDraftCleanup: () => {}
}))
vi.mock('./session/structured/use-structured-agent-session', () => ({
  useStructuredAgentSession: (args: {
    agent: string
    sessionId: string
    target: RuntimeClientTarget
    transportEnabled?: boolean
    providerStarting?: boolean
    hostOptionStamp?: string
    onProviderObserved?: (agent: string, providerSwitchedAtFence: number) => void
    providerSwitchFence?: number | null
  }) => {
    const optionCatalog = useMemo(() => structuredAgentSessionSeedCatalog(args.agent), [args.agent])
    const state = useStructuredAgentSessionOptionState({
      ...args,
      transportEnabled: args.transportEnabled ?? true,
      optionCatalog,
      identity: `${args.agent}:${args.sessionId}`,
      fence: mocks.fence,
      newLaunch: false,
      seedsModel: false,
      providerVisible: true,
      providerStarting: args.providerStarting ?? false,
      hostOptionStamp: args.hostOptionStamp ?? '',
      readsBeforeStart: true,
      turnId: null,
      unloadedTurnRevisions: undefined
    })
    mocks.latestOption = { optionState: state.optionState, optionView: state.optionView }
    return { fence: mocks.fence }
  }
}))

const pushStatus = (event: AgentSessionStatusEvent) => {
  for (const listener of mocks.statusListeners) {
    listener.onEvent(event)
  }
}

const statusSummary = (
  sessionId: string,
  overrides: Partial<AgentSessionStatusSummary> = {}
): AgentSessionStatusSummary => ({
  sessionId,
  workspaceId: 'ws-1',
  agent: 'claude',
  providerSwitchedAtFence: 0,
  status: 'idle',
  latestPrompt: '',
  updatedAt: 1,
  ...overrides
})

async function setupSupersededCase(
  sessionId: string,
  agent: string,
  fence: number,
  statusOverrides: Partial<AgentSessionStatusSummary>,
  disconnect = false
) {
  mocks.fence = fence
  mocks.optionsReply.mockResolvedValue({
    agent,
    providerSwitchedAtFence: fence,
    models: [],
    current: { permissionMode: 'ask' }
  })
  const props: Omit<NativeChatStructuredViewProps, 'mode'> = {
    tabId: 'tab-1',
    sessionId,
    agent: 'claude',
    target: LOCAL_TARGET,
    isVisible: true,
    isFocusedGroup: true
  }
  const hook = renderHook(() => useNativeChatStructuredSessionController(props, PROVISIONAL_LAUNCH))
  await waitFor(() => expect(mocks.statusListeners.size).toBeGreaterThan(0))
  act(() => {
    pushStatus({ type: 'snapshot', sessions: [statusSummary(sessionId, statusOverrides)] })
    if (disconnect) {
      // Disconnect revokes live execution but retains launchPermissionMode and runningPermissionMode.
      for (const listener of Array.from(mocks.statusListeners)) {
        listener.onClose()
      }
    }
  })
  return hook
}

const currentPermissionDescriptor = () =>
  mocks.latestOption
    ? structuredAgentSessionPermissionDescriptor(
        mocks.latestOption.optionView(mocks.latestOption.optionState, undefined)
      )
    : null

function expectAppliedAsk() {
  const descriptor = currentPermissionDescriptor()
  expect(descriptor?.kind.type === 'select' ? descriptor.kind.currentValue : null).toBe('ask')
  expect(descriptor?.valueSource).toBe('applied')
  expect(descriptor?.activeValue).toBeUndefined()
}

describe('resolveStructuredSessionActiveAgent', () => {
  const resolve = (
    statusAgent: string | null,
    statusSwitchFence: number | null,
    obs?: readonly [string, number],
    homeAgent: string | null = null
  ) =>
    resolveStructuredSessionActiveAgent({
      statusAgent,
      statusSwitchFence,
      observed: obs ? { agent: obs[0], providerSwitchedAtFence: obs[1] } : null,
      homeAgent,
      tabAgent: 'claude'
    })

  it('orders status vs observed by switch fence, breaks ties to status, keeps legacy untagged status, and falls back to Home then tab', () => {
    expect(resolve('claude', 0, ['antigravity', 2])).toBe('antigravity')
    expect(resolve('antigravity', 2, ['codex', 4])).toBe('codex')
    expect(resolve('claude', 4, ['codex', 4])).toBe('claude')
    expect(resolve(null, null, ['codex', 4], 'claude')).toBe('codex')
    expect(resolve('claude', null, ['antigravity', 2], 'codex')).toBe('claude')
    expect(resolve(null, null, undefined, 'antigravity')).toBe('antigravity')
    expect(resolve(null, null)).toBe('claude')
  })
})

const ACCEPT_EDITS_STATUS = {
  launchPermissionMode: 'accept-edits',
  runningPermissionMode: 'accept-edits'
} as const

describe('superseded status gating', () => {
  const reset = () => {
    cleanup()
    mocks.statusListeners.clear()
    mocks.optionsReply.mockReset()
    mocks.fence = 4
    mocks.latestOption = null
    resetStructuredAgentSessionStatusFeedsForTests()
  }
  beforeEach(reset)
  afterEach(reset)

  it('does not overlay retained Claude permission modes onto a newer Codex switch at fence 4', async () => {
    const { result } = await setupSupersededCase(
      'session-cross-agent',
      'codex',
      4,
      {
        ...ACCEPT_EDITS_STATUS,
        hostExecutionOwned: true,
        hostExecutionPhase: 'ready',
        runtimePermission: { fence: 4, mode: 'accept-edits' }
      },
      true
    )
    await waitFor(() => {
      expect(result.current.activeAgent).toBe('codex')
      expect(mocks.latestOption?.optionState.optionsAnswerPresent).toBe(true)
    })
    expectAppliedAsk()
  })

  it('ignores stale fence-0 Claude permission status after a same-agent round trip to fence 6', async () => {
    await setupSupersededCase('session-round-trip', 'claude', 6, {
      ...ACCEPT_EDITS_STATUS,
      runtimePermission: { fence: 6, mode: 'accept-edits' }
    })
    await waitFor(() => {
      expect(mocks.latestOption?.optionState.optionsAnswerPresent).toBe(true)
      expect(mocks.latestOption?.optionState.permissionMode).toBe('ask')
    })
    expectAppliedAsk()

    const readCountAfterObservation = mocks.optionsReply.mock.calls.length
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.optionsReply.mock.calls.length).toBe(readCountAfterObservation)

    // Once matching fence-6 status catches up, its permission report applies again.
    act(() => {
      pushStatus({
        type: 'status',
        session: statusSummary('session-round-trip', {
          ...ACCEPT_EDITS_STATUS,
          providerSwitchedAtFence: 6,
          updatedAt: 2
        })
      })
    })
    const refreshed = currentPermissionDescriptor()
    expect(refreshed?.valueSource).toBe('dispatched')
    expect(refreshed?.activeValue).toBe('accept-edits')
  })

  it('suppresses superseded staged harness target when options advance to Antigravity at fence 6', async () => {
    const { result } = await setupSupersededCase('session-staged-resurrection', 'antigravity', 6, {
      stagedTargetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    await waitFor(() => expect(result.current.activeAgent).toBe('antigravity'))
    expect(result.current.hostExecution.stagedTargetSelection).toBeUndefined()
    expect(
      resolveHarnessSwitchCurrent({
        activeAgent: result.current.activeAgent,
        picked: undefined,
        activeOptimistic: null,
        stagedTargetSelection: result.current.hostExecution.stagedTargetSelection,
        stagedTargetSupported: true
      })
    ).toBeUndefined()
  })
})
