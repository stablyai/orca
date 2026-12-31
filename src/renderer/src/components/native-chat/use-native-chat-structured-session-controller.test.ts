// @vitest-environment happy-dom
import { useMemo } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusEvent } from '#shared/agent-session/agent-session-wire'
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

type LatestOptionState = {
  optionState: StructuredAgentSessionOptionState
  optionView: ReturnType<typeof useStructuredAgentSessionOptionState>['optionView']
}

const mocks = vi.hoisted(() => {
  const statusListeners = new Set<{
    onEvent: (event: AgentSessionStatusEvent) => void
    onClose: () => void
  }>()
  const state: {
    statusListeners: typeof statusListeners
    optionsReply: ReturnType<typeof vi.fn<() => Promise<AgentSessionOptionsResult>>>
    fence: number | null
    latestOption: LatestOptionState | null
  } = {
    statusListeners,
    optionsReply: vi.fn<() => Promise<AgentSessionOptionsResult>>(),
    fence: 4,
    latestOption: null
  }
  return state
})

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: (
    _target: unknown,
    onEvent: (event: AgentSessionStatusEvent) => void,
    _onError: (error: unknown) => void,
    onClose: () => void
  ) => {
    const entry = { onEvent, onClose }
    mocks.statusListeners.add(entry)
    return Promise.resolve({
      unsubscribe: () => {
        mocks.statusListeners.delete(entry)
      }
    })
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

vi.mock('@/lib/bots/workspaces/bot-workspace', () => ({
  useBotForChat: () => null
}))

vi.mock('@/lib/agent-session/tab-identity/native-chat-visual-owner', () => ({
  useNativeChatTabVisualOwner: () => null
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => false
}))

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
      agent: args.agent,
      transportEnabled: args.transportEnabled ?? true,
      optionCatalog,
      identity: `${args.agent}:${args.sessionId}`,
      fence: mocks.fence,
      sessionId: args.sessionId,
      target: args.target,
      newLaunch: false,
      seedsModel: false,
      providerVisible: true,
      providerStarting: args.providerStarting ?? false,
      hostOptionStamp: args.hostOptionStamp ?? '',
      readsBeforeStart: true,
      turnId: null,
      unloadedTurnRevisions: undefined,
      ...(args.onProviderObserved ? { onProviderObserved: args.onProviderObserved } : {}),
      ...(args.providerSwitchFence !== undefined
        ? { providerSwitchFence: args.providerSwitchFence }
        : {})
    })
    mocks.latestOption = { optionState: state.optionState, optionView: state.optionView }
    return { fence: mocks.fence }
  }
}))

function pushStatus(event: AgentSessionStatusEvent): void {
  for (const listener of mocks.statusListeners) {
    listener.onEvent(event)
  }
}

function closeStatusStreams(): void {
  for (const listener of Array.from(mocks.statusListeners)) {
    listener.onClose()
  }
}

const PROVISIONAL_LAUNCH: ReturnType<typeof useNativeChatProvisionalLaunch> = {
  lifecycle: null,
  launch: undefined,
  failure: null,
  retry: () => {},
  starting: false,
  sendThroughLaunch: () => false,
  transportEnabled: true
}

function renderController(sessionId: string) {
  const props: Omit<NativeChatStructuredViewProps, 'mode'> = {
    tabId: 'tab-1',
    sessionId,
    agent: 'claude',
    target: LOCAL_TARGET,
    isVisible: true,
    isFocusedGroup: true
  }
  return renderHook(() => useNativeChatStructuredSessionController(props, PROVISIONAL_LAUNCH))
}

function currentPermissionDescriptor() {
  if (!mocks.latestOption) {
    return null
  }
  return structuredAgentSessionPermissionDescriptor(
    mocks.latestOption.optionView(mocks.latestOption.optionState, undefined)
  )
}

describe('resolveStructuredSessionActiveAgent', () => {
  it('orders status and observed options evidence by switch fence, breaking ties to status', () => {
    // Retained status at A(0) while options read returns B(2).
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'claude',
        statusSwitchFence: 0,
        observed: { agent: 'antigravity', providerSwitchedAtFence: 2 },
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('antigravity')

    // B status skipped, C(4) arrives in options; delayed B(2) status still loses to C(4).
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'antigravity',
        statusSwitchFence: 2,
        observed: { agent: 'codex', providerSwitchedAtFence: 4 },
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('codex')

    // Tie at fence 4: status wins ties.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'claude',
        statusSwitchFence: 4,
        observed: { agent: 'codex', providerSwitchedAtFence: 4 },
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('claude')

    // Missing status retains observed agent.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: null,
        statusSwitchFence: null,
        observed: { agent: 'codex', providerSwitchedAtFence: 4 },
        homeAgent: 'claude',
        tabAgent: 'claude'
      })
    ).toBe('codex')
  })

  it('keeps legacy untagged hosts on status and falls back to matching Home then tab when evidence is absent', () => {
    // Legacy untagged host: status has no providerSwitchedAtFence.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'claude',
        statusSwitchFence: null,
        observed: { agent: 'antigravity', providerSwitchedAtFence: 2 },
        homeAgent: 'codex',
        tabAgent: 'claude'
      })
    ).toBe('claude')

    // No status or observation: matching Home agent beats stale tab agent.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: null,
        statusSwitchFence: null,
        observed: null,
        homeAgent: 'antigravity',
        tabAgent: 'claude'
      })
    ).toBe('antigravity')

    // Ordinary chat with no evidence falls back to tab agent.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: null,
        statusSwitchFence: null,
        observed: null,
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('claude')
  })
})

describe('superseded status gating', () => {
  beforeEach(() => {
    mocks.statusListeners.clear()
    mocks.optionsReply.mockReset()
    mocks.fence = 4
    mocks.latestOption = null
    resetStructuredAgentSessionStatusFeedsForTests()
  })

  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionStatusFeedsForTests()
    mocks.statusListeners.clear()
  })

  it('does not overlay retained Claude permission modes onto a newer Codex switch at fence 4', async () => {
    mocks.fence = 4
    mocks.optionsReply.mockResolvedValue({
      agent: 'codex',
      providerSwitchedAtFence: 4,
      models: [],
      current: { permissionMode: 'ask' }
    })

    const { result } = renderController('session-cross-agent')
    await waitFor(() => expect(mocks.statusListeners.size).toBeGreaterThan(0))

    act(() => {
      pushStatus({
        type: 'snapshot',
        sessions: [
          {
            sessionId: 'session-cross-agent',
            workspaceId: 'ws-1',
            agent: 'claude',
            providerSwitchedAtFence: 0,
            status: 'idle',
            latestPrompt: '',
            updatedAt: 1,
            hostExecutionOwned: true,
            hostExecutionPhase: 'ready',
            launchPermissionMode: 'accept-edits',
            runningPermissionMode: 'accept-edits',
            runtimePermission: { fence: 4, mode: 'accept-edits' }
          }
        ]
      })
      // Disconnect revokes live execution but retains launchPermissionMode and runningPermissionMode.
      closeStatusStreams()
    })

    await waitFor(() => {
      expect(result.current.activeAgent).toBe('codex')
      expect(mocks.latestOption?.optionState.optionsAnswerPresent).toBe(true)
    })

    const descriptor = currentPermissionDescriptor()
    expect(descriptor).not.toBeNull()
    expect(descriptor?.kind.type === 'select' ? descriptor.kind.currentValue : null).toBe('ask')
    expect(descriptor?.valueSource).toBe('applied')
    expect(descriptor?.activeValue).toBeUndefined()
  })

  it('ignores stale fence-0 Claude permission status after a same-agent round trip to fence 6', async () => {
    mocks.fence = 6
    mocks.optionsReply.mockResolvedValue({
      agent: 'claude',
      providerSwitchedAtFence: 6,
      models: [],
      current: { permissionMode: 'ask' }
    })

    renderController('session-round-trip')
    await waitFor(() => expect(mocks.statusListeners.size).toBeGreaterThan(0))

    act(() => {
      pushStatus({
        type: 'snapshot',
        sessions: [
          {
            sessionId: 'session-round-trip',
            workspaceId: 'ws-1',
            agent: 'claude',
            providerSwitchedAtFence: 0,
            status: 'idle',
            latestPrompt: '',
            updatedAt: 1,
            launchPermissionMode: 'accept-edits',
            runningPermissionMode: 'accept-edits',
            runtimePermission: { fence: 6, mode: 'accept-edits' }
          }
        ]
      })
    })

    await waitFor(() => {
      expect(mocks.latestOption?.optionState.optionsAnswerPresent).toBe(true)
      expect(mocks.latestOption?.optionState.permissionMode).toBe('ask')
    })

    const descriptor = currentPermissionDescriptor()
    expect(descriptor).not.toBeNull()
    expect(descriptor?.kind.type === 'select' ? descriptor.kind.currentValue : null).toBe('ask')
    expect(descriptor?.valueSource).toBe('applied')
    expect(descriptor?.activeValue).toBeUndefined()

    const readCountAfterObservation = mocks.optionsReply.mock.calls.length
    await act(async () => {
      await Promise.resolve()
    })
    expect(mocks.optionsReply.mock.calls.length).toBe(readCountAfterObservation)

    // Once matching fence-6 status catches up, its permission report applies again.
    act(() => {
      pushStatus({
        type: 'status',
        session: {
          sessionId: 'session-round-trip',
          workspaceId: 'ws-1',
          agent: 'claude',
          providerSwitchedAtFence: 6,
          status: 'idle',
          latestPrompt: '',
          updatedAt: 2,
          launchPermissionMode: 'accept-edits',
          runningPermissionMode: 'accept-edits'
        }
      })
    })

    const refreshed = currentPermissionDescriptor()
    expect(refreshed?.valueSource).toBe('dispatched')
    expect(refreshed?.activeValue).toBe('accept-edits')
  })

  it('suppresses superseded staged harness target when options advance to Antigravity at fence 6', async () => {
    mocks.fence = 6
    mocks.optionsReply.mockResolvedValue({
      agent: 'antigravity',
      providerSwitchedAtFence: 6,
      models: [],
      current: { permissionMode: 'ask' }
    })

    const { result } = renderController('session-staged-resurrection')
    await waitFor(() => expect(mocks.statusListeners.size).toBeGreaterThan(0))

    act(() => {
      pushStatus({
        type: 'snapshot',
        sessions: [
          {
            sessionId: 'session-staged-resurrection',
            workspaceId: 'ws-1',
            agent: 'claude',
            providerSwitchedAtFence: 0,
            status: 'idle',
            latestPrompt: '',
            updatedAt: 1,
            stagedTargetSelection: {
              agent: 'codex',
              options: { model: 'gpt-6.2-sol' }
            }
          }
        ]
      })
    })

    await waitFor(() => {
      expect(result.current.activeAgent).toBe('antigravity')
    })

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
