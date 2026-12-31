// @vitest-environment happy-dom
import { useMemo } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

type Listener = { onEvent: (e: AgentSessionStatusEvent) => void; onClose: () => void }
type SubArgs = [unknown, Listener['onEvent'], unknown, Listener['onClose']]
type OptionResult = AgentSessionOptionsResult
type SessionHookArgs = Parameters<typeof useStructuredAgentSessionOptionState>[0]
type Mocks = {
  subs: Set<Listener>
  opts: ReturnType<typeof vi.fn<() => Promise<OptionResult>>>
  fence: number | null
  opt: ReturnType<typeof useStructuredAgentSessionOptionState> | null
}
const mocks = vi.hoisted((): Mocks => ({ subs: new Set(), opts: vi.fn(), fence: 4, opt: null }))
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
  subscribeStructuredAgentSessionStatus: (...[, onEvent, , onClose]: SubArgs) => {
    const entry = { onEvent, onClose }
    mocks.subs.add(entry)
    return Promise.resolve({ unsubscribe: () => mocks.subs.delete(entry) })
  }
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (_t: unknown, method: string) =>
    method === 'agentSession.options'
      ? mocks.opts()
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
    args: Partial<SessionHookArgs> & Pick<SessionHookArgs, 'agent' | 'sessionId' | 'target'>
  ) => {
    mocks.opt = useStructuredAgentSessionOptionState({
      newLaunch: false,
      seedsModel: false,
      providerVisible: true,
      readsBeforeStart: true,
      turnId: null,
      unloadedTurnRevisions: undefined,
      transportEnabled: true,
      providerStarting: false,
      hostOptionStamp: '',
      ...args,
      optionCatalog: useMemo(() => structuredAgentSessionSeedCatalog(args.agent), [args.agent]),
      identity: `${args.agent}:${args.sessionId}`,
      fence: mocks.fence
    })
    return { fence: mocks.fence }
  }
}))

const pushSession = (id: string, over: Partial<AgentSessionStatusSummary> = {}, snap = false) => {
  const s: AgentSessionStatusSummary = {
    sessionId: id,
    workspaceId: 'w',
    agent: 'claude',
    providerSwitchedAtFence: 0,
    status: 'idle',
    latestPrompt: '',
    updatedAt: 1,
    ...over
  }
  mocks.subs.forEach((l) =>
    l.onEvent(snap ? { type: 'snapshot', sessions: [s] } : { type: 'status', session: s })
  )
}
const askOptions = (agent: string, fence: number, permissionMode = 'ask'): OptionResult => ({
  agent,
  providerSwitchedAtFence: fence,
  steering: 'inject',
  models: [],
  current: { permissionMode, ultracode: false, fastMode: false, interactionMode: 'default' }
})
const BASE_PROPS = {
  tabId: 't',
  agent: 'claude' as const,
  target: LOCAL_TARGET,
  isVisible: true,
  isFocusedGroup: true
}
const EDIT_MODES = { launchPermissionMode: 'accept-edits', runningPermissionMode: 'accept-edits' }
const CODEX_STAGE = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
const useSwitchHook = (sessionId: string, providerSwitchFence: number, staged?: null) =>
  useNativeChatHarnessSwitch({
    sessionId,
    target: LOCAL_TARGET,
    transportEnabled: true,
    activeAgent: 'claude',
    fence: 6,
    providerSwitchFence,
    stagedTargetSelection: staged
  })
const initDrafts = async () => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
}
const deferOptions = (fence: number) => {
  let resolve!: (value: OptionResult) => void
  mocks.fence = fence
  mocks.opts.mockImplementation(() => new Promise((r) => void (resolve = r)))
  return () => resolve
}
const mountController = (sessionId: string) =>
  renderHook(() =>
    useNativeChatStructuredSessionController({ ...BASE_PROPS, sessionId }, PROVISIONAL_LAUNCH)
  )
const waitSub = () => waitFor(() => expect(mocks.subs.size).toBeGreaterThan(0))
const waitAns = () => waitFor(() => expect(mocks.opt?.optionState.optionsAnswerPresent).toBe(true))
async function setupCase(
  id: string,
  agent: string,
  fence: number,
  over: Partial<AgentSessionStatusSummary>,
  drop = false
) {
  mocks.fence = fence
  mocks.opts.mockResolvedValue(askOptions(agent, fence))
  const hook = mountController(id)
  await waitSub()
  act(() => {
    pushSession(id, over, true)
    if (drop) {
      Array.from(mocks.subs).forEach((l) => l.onClose())
    }
  })
  return hook
}
const currentPermission = () =>
  mocks.opt
    ? structuredAgentSessionPermissionDescriptor(
        mocks.opt.optionView(mocks.opt.optionState, undefined)
      )
    : null
const expectAppliedAsk = () => {
  const d = currentPermission()
  expect(d).toMatchObject({ kind: { type: 'select', currentValue: 'ask' }, valueSource: 'applied' })
  expect(d?.activeValue).toBeUndefined()
}
const pickCodex = async (get: () => ReturnType<typeof useNativeChatHarnessSwitch>) => {
  await act(async () => expect(await get()?.switchTo('codex', CODEX_STAGE.options)).toBe(true))
  expect(get()?.pickedTargetSelection).toEqual(CODEX_STAGE)
}
describe('resolveStructuredSessionActiveAgent', () => {
  it('orders status vs observed by switch fence, breaks ties to status, keeps legacy untagged status, and falls back to Home then tab', () => {
    const r = (a: string | null, f: number | null, o?: [string, number], h: string | null = null) =>
      resolveStructuredSessionActiveAgent({
        statusAgent: a,
        statusSwitchFence: f,
        observed: o ? { agent: o[0], providerSwitchedAtFence: o[1] } : null,
        homeAgent: h,
        tabAgent: 'claude'
      })
    expect([
      r('claude', 0, ['antigravity', 2]),
      r('antigravity', 2, ['codex', 4]),
      r('claude', 4, ['codex', 4]),
      r(null, null, ['codex', 4], 'claude'),
      r('claude', null, ['antigravity', 2], 'codex'),
      r(null, null, undefined, 'antigravity'),
      r(null, null)
    ]).toEqual(['antigravity', 'codex', 'claude', 'codex', 'claude', 'antigravity', 'claude'])
  })
})
describe('superseded status gating', () => {
  afterEach(() => {
    cleanup()
    mocks.subs.clear()
    mocks.opts.mockReset()
    mocks.fence = 4
    mocks.opt = null
    resetStructuredAgentSessionStatusFeedsForTests()
    clearDraftMemoryForTests()
    resetNativeChatComposerDraftPersistenceForTests()
    resetNativeChatComposerDraftLoadForTests()
    setNativeChatComposerDraftStorageForTests(null)
  })
  it('does not overlay retained Claude permission modes onto a newer Codex switch at fence 4', async () => {
    const status = {
      ...EDIT_MODES,
      hostExecutionOwned: true,
      hostExecutionPhase: 'ready',
      runtimePermission: { fence: 4, mode: 'accept-edits' }
    } as const
    const { result } = await setupCase('s-cross', 'codex', 4, status, true)
    await waitAns()
    expect(result.current.activeAgent).toBe('codex')
    expectAppliedAsk()
  })
  it('ignores stale fence-0 Claude permission status after a same-agent round trip to fence 6 and avoids catch-up re-reads', async () => {
    const base = { ...EDIT_MODES, permissionMode: 'ask' }
    await setupCase('s-rt', 'claude', 6, {
      ...base,
      runtimePermission: { fence: 6, mode: 'accept-edits' }
    })
    await waitAns()
    expect(mocks.opt?.optionState.permissionMode).toBe('ask')
    expectAppliedAsk()
    const reads = mocks.opts.mock.calls.length
    await act(() => Promise.resolve())
    expect(mocks.opts.mock.calls.length).toBe(reads)
    await act(async () =>
      pushSession('s-rt', { ...base, providerSwitchedAtFence: 6, updatedAt: 2 })
    )
    expect(mocks.opts.mock.calls.length).toBe(reads)
    const p = currentPermission()
    expect([p?.valueSource, p?.activeValue]).toEqual(['dispatched', 'accept-edits'])
  })
  it('suppresses superseded staged harness target when options advance to Antigravity at fence 6', async () => {
    const { result } = await setupCase('s-stage', 'antigravity', 6, {
      stagedTargetSelection: CODEX_STAGE
    })
    await waitFor(() => expect(result.current.activeAgent).toBe('antigravity'))
    expect(result.current.hostExecution.stagedTargetSelection).toBeUndefined()
  })
  it('clears a consumed local Codex stage after a skipped round trip while preserving a fresh post-switch pick', async () => {
    await initDrafts()
    const id = 's-draft'
    const answer = deferOptions(6)
    const props = { ...BASE_PROPS, sessionId: id }
    const { result, unmount } = renderHook(() => {
      const s = useNativeChatStructuredSessionController(props, PROVISIONAL_LAUNCH)
      const h = useNativeChatHarnessSwitch({
        sessionId: id,
        target: LOCAL_TARGET,
        transportEnabled: true,
        activeAgent: s.activeAgent,
        fence: s.controller.fence,
        providerSwitchFence: s.providerSwitchFence,
        stagedTargetSelection: s.hostExecution.stagedTargetSelection
      })
      return { s, h }
    })
    await waitSub()
    act(() => pushSession(id, {}, true))
    await pickCodex(() => result.current.h)
    act(() => pushSession(id, { stagedTargetSelection: CODEX_STAGE, updatedAt: 2 }))
    expect(result.current.h?.pickedTargetSelection).toEqual(CODEX_STAGE)
    await act(async () => answer()(askOptions('claude', 6)))
    await waitAns()
    const { s, h } = result.current
    const draft = readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(id))
    expect([
      s.activeAgent,
      s.hostExecution.stagedTargetSelection,
      h?.pickedTargetSelection,
      h?.targetSelection,
      draft.targetSelection
    ]).toEqual(['claude', undefined, undefined, { agent: 'claude' }, undefined])
    await pickCodex(() => result.current.h)
    unmount()
    expect(renderHook(() => useSwitchHook(id, 6)).result.current?.pickedTargetSelection).toEqual(
      CODEX_STAGE
    )
  })
  it('revalidates when catch-up status equals the pre-mask stamp but differs from the accepted answer', async () => {
    const id = 's-masked'
    const answer = deferOptions(6)
    const { result } = mountController(id)
    await waitSub()
    await act(async () => pushSession(id, { permissionMode: 'ask' }, true))
    await waitFor(() => expect(answer()).toBeDefined())
    await act(async () => answer()(askOptions('claude', 6, 'auto')))
    await waitFor(() => expect(mocks.opt?.optionState.permissionMode).toBe('auto'))
    expect(result.current.hostExecution.optionStamp).toBe('')
    const reads = mocks.opts.mock.calls.length
    mocks.opts.mockResolvedValue(askOptions('claude', 6))
    await act(async () =>
      pushSession(id, { permissionMode: 'ask', providerSwitchedAtFence: 6, updatedAt: 3 })
    )
    expect([
      result.current.hostExecution.providerSwitchedAtFence,
      mocks.opts.mock.calls.length - reads,
      mocks.opt?.optionState.permissionMode
    ]).toEqual([6, 1, 'ask'])
  })
  it('preserves a newer local pick across a stale empty host stage on remount', async () => {
    await initDrafts()
    const first = renderHook(() => useSwitchHook('s-remount', 6))
    await pickCodex(() => first.result.current)
    first.unmount()
    const initialProps: { f: number; s?: null } = { f: 0, s: null }
    const next = renderHook(({ f, s }) => useSwitchHook('s-remount', f, s), { initialProps })
    expect(next.result.current?.pickedTargetSelection).toEqual(CODEX_STAGE)
    next.rerender({ f: 6, s: undefined })
    expect(next.result.current?.pickedTargetSelection).toEqual(CODEX_STAGE)
    next.rerender({ f: 6, s: null })
    expect(next.result.current?.pickedTargetSelection).toBeUndefined()
  })
})
