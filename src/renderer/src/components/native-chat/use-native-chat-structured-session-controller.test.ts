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
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { resetStructuredAgentSessionStatusFeedsForTests } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearDraftMemoryForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { resetNativeChatComposerDraftPersistenceForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { useNativeChatHarnessSwitch } from './session/options/structured/use-native-chat-harness-switch'
import { useStructuredAgentSessionOptionState } from './session/options/structured/use-structured-agent-session-option-state'
import {
  resolveStructuredSessionActiveAgent,
  useNativeChatStructuredSessionController
} from './use-native-chat-structured-session-controller'

type Mocks = {
  statusListeners: Set<{ onEvent: (e: AgentSessionStatusEvent) => void; onClose: () => void }>
  optionsReply: ReturnType<typeof vi.fn<() => Promise<AgentSessionOptionsResult>>>
  fence: number | null
  latestOption: ReturnType<typeof useStructuredAgentSessionOptionState> | null
}
const mocks = vi.hoisted((): Mocks => ({
  statusListeners: new Set(),
  optionsReply: vi.fn<() => Promise<AgentSessionOptionsResult>>(),
  fence: 4,
  latestOption: null
}))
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
    _t: unknown,
    onEvent: (e: AgentSessionStatusEvent) => void,
    _e: unknown,
    onClose: () => void
  ) => {
    const entry = { onEvent, onClose }
    mocks.statusListeners.add(entry)
    return Promise.resolve({ unsubscribe: () => mocks.statusListeners.delete(entry) })
  }
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (_t: unknown, method: string) =>
    method === 'agentSession.options'
      ? mocks.optionsReply()
      : method === 'agentSession.setTargetSelection'
        ? Promise.resolve({ ok: true })
        : Promise.reject(new Error(`Unexpected call: ${method}`))
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapability: () => true,
  useStructuredAgentSessionHostCapabilityState: () => 'supported',
  useStructuredAgentSessionOwnPermissionState: () => 'supported',
  structuredAgentSessionHostKey: () => 'local'
}))
vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)
vi.mock('@/lib/agent-session/options/native-chat-session-option-settings-write', () => ({
  rememberChosenModel: () => {}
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
  useStructuredAgentSession: (
    args: Pick<
      Parameters<typeof useStructuredAgentSessionOptionState>[0],
      'agent' | 'sessionId' | 'target' | 'onProviderObserved' | 'providerSwitchFence'
    > & { transportEnabled?: boolean; providerStarting?: boolean; hostOptionStamp?: string }
  ) => {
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
    mocks.latestOption = state
    return { fence: mocks.fence }
  }
}))

const pushSession = (
  sessionId: string,
  overrides: Partial<AgentSessionStatusSummary> = {},
  snapshot = false
) => {
  const session: AgentSessionStatusSummary = {
    sessionId,
    workspaceId: 'ws-1',
    agent: 'claude',
    providerSwitchedAtFence: 0,
    status: 'idle',
    latestPrompt: '',
    updatedAt: 1,
    ...overrides
  }
  const event: AgentSessionStatusEvent = snapshot
    ? { type: 'snapshot', sessions: [session] }
    : { type: 'status', session }
  mocks.statusListeners.forEach((listener) => listener.onEvent(event))
}

const askOptions = (agent: string, providerSwitchedAtFence: number): AgentSessionOptionsResult => ({
  agent,
  providerSwitchedAtFence,
  models: [],
  current: { permissionMode: 'ask' }
})
const BASE_PROPS = {
  tabId: 'tab-1',
  agent: 'claude' as const,
  target: LOCAL_TARGET,
  isVisible: true,
  isFocusedGroup: true
}

async function setupSupersededCase(
  sessionId: string,
  agent: string,
  fence: number,
  statusOverrides: Partial<AgentSessionStatusSummary>,
  disconnect = false
) {
  mocks.fence = fence
  mocks.optionsReply.mockResolvedValue(askOptions(agent, fence))
  const hook = renderHook(() =>
    useNativeChatStructuredSessionController({ ...BASE_PROPS, sessionId }, PROVISIONAL_LAUNCH)
  )
  await waitFor(() => expect(mocks.statusListeners.size).toBeGreaterThan(0))
  act(() => {
    pushSession(sessionId, statusOverrides, true)
    if (disconnect) {
      Array.from(mocks.statusListeners).forEach((listener) => listener.onClose())
    }
  })
  return hook
}

const currentPermission = () =>
  mocks.latestOption
    ? structuredAgentSessionPermissionDescriptor(
        mocks.latestOption.optionView(mocks.latestOption.optionState, undefined)
      )
    : null
const expectAppliedAsk = () => {
  const d = currentPermission()
  expect(d).toMatchObject({ kind: { type: 'select', currentValue: 'ask' }, valueSource: 'applied' })
  expect(d?.activeValue).toBeUndefined()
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
const CODEX_STAGE = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
describe('superseded status gating', () => {
  const reset = () => {
    cleanup()
    mocks.statusListeners.clear()
    mocks.optionsReply.mockReset()
    mocks.fence = 4
    mocks.latestOption = null
    resetStructuredAgentSessionStatusFeedsForTests()
    clearDraftMemoryForTests()
    resetNativeChatComposerDraftPersistenceForTests()
    resetNativeChatComposerDraftLoadForTests()
    setNativeChatComposerDraftStorageForTests(null)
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
    await waitFor(() => expect(mocks.latestOption?.optionState.optionsAnswerPresent).toBe(true))
    expect(result.current.activeAgent).toBe('codex')
    expectAppliedAsk()
  })
  it('ignores stale fence-0 Claude permission status after a same-agent round trip to fence 6 and avoids catch-up re-reads', async () => {
    await setupSupersededCase('session-round-trip', 'claude', 6, {
      ...ACCEPT_EDITS_STATUS,
      permissionMode: 'ask',
      runtimePermission: { fence: 6, mode: 'accept-edits' }
    })
    await waitFor(() => expect(mocks.latestOption?.optionState.optionsAnswerPresent).toBe(true))
    expect(mocks.latestOption?.optionState.permissionMode).toBe('ask')
    expectAppliedAsk()
    const reads = mocks.optionsReply.mock.calls.length
    await act(() => Promise.resolve())
    expect(mocks.optionsReply.mock.calls.length).toBe(reads)
    await act(async () =>
      pushSession('session-round-trip', {
        ...ACCEPT_EDITS_STATUS,
        permissionMode: 'ask',
        providerSwitchedAtFence: 6,
        updatedAt: 2
      })
    )
    expect(mocks.optionsReply.mock.calls.length).toBe(reads)
    expect(currentPermission()).toMatchObject({
      valueSource: 'dispatched',
      activeValue: 'accept-edits'
    })
  })

  it('suppresses superseded staged harness target when options advance to Antigravity at fence 6', async () => {
    const { result } = await setupSupersededCase('session-staged-resurrection', 'antigravity', 6, {
      stagedTargetSelection: CODEX_STAGE
    })
    await waitFor(() => expect(result.current.activeAgent).toBe('antigravity'))
    expect(result.current.hostExecution.stagedTargetSelection).toBeUndefined()
  })

  it('clears a consumed local Codex stage after a skipped round trip while preserving a fresh post-switch pick', async () => {
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
    const id = 'session-roundtrip-local-draft'
    let resolveOptions: ((value: AgentSessionOptionsResult) => void) | null = null
    mocks.fence = 6
    mocks.optionsReply.mockImplementation(() => new Promise((r) => void (resolveOptions = r)))
    const props = { ...BASE_PROPS, sessionId: id }
    const base = { sessionId: id, target: LOCAL_TARGET, transportEnabled: true }
    const { result, unmount } = renderHook(() => {
      const s = useNativeChatStructuredSessionController(props, PROVISIONAL_LAUNCH)
      const h = useNativeChatHarnessSwitch({
        ...base,
        activeAgent: s.activeAgent,
        fence: s.controller.fence,
        providerSwitchFence: s.providerSwitchFence,
        stagedTargetSelection: s.hostExecution.stagedTargetSelection
      })
      return { s, h }
    })
    await waitFor(() => expect(mocks.statusListeners.size).toBeGreaterThan(0))
    act(() => pushSession(id, {}, true))
    const pickCodex = () =>
      act(async () =>
        expect(await result.current.h?.switchTo('codex', CODEX_STAGE.options)).toBe(true)
      )
    await pickCodex()
    act(() => pushSession(id, { stagedTargetSelection: CODEX_STAGE, updatedAt: 2 }))
    expect(result.current.h?.pickedTargetSelection).toEqual(CODEX_STAGE)
    await act(async () => resolveOptions?.(askOptions('claude', 6)))
    await waitFor(() => expect(mocks.latestOption?.optionState.optionsAnswerPresent).toBe(true))
    const { s, h } = result.current
    expect(s.activeAgent).toBe('claude')
    expect(s.hostExecution.stagedTargetSelection).toBeUndefined()
    expect(h?.pickedTargetSelection).toBeUndefined()
    expect(h?.targetSelection).toEqual({ agent: 'claude' })
    expect(
      readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(id)).targetSelection
    ).toBeUndefined()
    await pickCodex()
    expect(result.current.h?.pickedTargetSelection).toEqual(CODEX_STAGE)
    unmount()
    const remount = renderHook(() =>
      useNativeChatHarnessSwitch({
        ...base,
        activeAgent: 'claude',
        fence: 6,
        providerSwitchFence: 6
      })
    )
    expect(remount.result.current?.pickedTargetSelection).toEqual(CODEX_STAGE)
  })
})
