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
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { useNativeChatHarnessSwitch } from './session/options/structured/use-native-chat-harness-switch'
import { useStructuredAgentSessionOptionState } from './session/options/structured/use-structured-agent-session-option-state'
import {
  resolveStructuredSessionActiveAgent,
  useNativeChatStructuredSessionController
} from './use-native-chat-structured-session-controller'

type Fence = number | null
type Listener = { onEvent: (e: AgentSessionStatusEvent) => void; onClose: () => void }
type SubArgs = [unknown, Listener['onEvent'], unknown, Listener['onClose']]
type OptArgs = Parameters<typeof useStructuredAgentSessionOptionState>[0]
type Staged = Parameters<typeof useNativeChatHarnessSwitch>[0]['stagedTargetSelection']
type Mocks = {
  subs: Set<Listener>
  opts: ReturnType<typeof vi.fn<() => Promise<AgentSessionOptionsResult>>>
  fence: number | null
  opt: ReturnType<typeof useStructuredAgentSessionOptionState> | null
}
const mocks = vi.hoisted((): Mocks => ({ subs: new Set(), opts: vi.fn(), fence: 4, opt: null }))
const LOCAL: RuntimeClientTarget = { kind: 'local' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controller only reads transportEnabled and launch.
const LAUNCH = { transportEnabled: true } as ReturnType<typeof useNativeChatProvisionalLaunch>

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: (...[, onEvent, , onClose]: SubArgs) => {
    const e = { onEvent, onClose }
    mocks.subs.add(e)
    return Promise.resolve({ unsubscribe: () => mocks.subs.delete(e) })
  }
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (_t: unknown, m: string) =>
    m === 'agentSession.options'
      ? mocks.opts()
      : m === 'agentSession.setTargetSelection'
        ? Promise.resolve({ ok: true })
        : Promise.reject(new Error(`Unexpected call: ${m}`))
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
vi.mock('./session/structured/use-structured-agent-session', () => ({
  useStructuredAgentSession: (
    a: Partial<OptArgs> & Pick<OptArgs, 'agent' | 'sessionId' | 'target'>
  ) => {
    const optionCatalog = useMemo(() => structuredAgentSessionSeedCatalog(a.agent), [a.agent])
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
      ...a,
      optionCatalog,
      identity: `${a.agent}:${a.sessionId}`,
      fence: mocks.fence
    })
    return { fence: mocks.fence, prompts: [] }
  }
}))

const EDIT = { launchPermissionMode: 'accept-edits', runningPermissionMode: 'accept-edits' }
const CODEX = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
const BASE = {
  tabId: 't',
  agent: 'claude' as const,
  target: LOCAL,
  isVisible: true,
  isFocusedGroup: true
}
const push = (id: string, over: Partial<AgentSessionStatusSummary> = {}, snap = false) => {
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
const askOpts = (agent: string, fence: number, pm = 'ask'): AgentSessionOptionsResult => ({
  agent,
  providerSwitchedAtFence: fence,
  steering: 'inject',
  models: [],
  current: { permissionMode: pm, ultracode: false, fastMode: false, interactionMode: 'default' }
})
const useSwitch = (id: string, pf: Fence, st?: Staged, f: Fence = 6, a = 'claude') =>
  useNativeChatHarnessSwitch({
    sessionId: id,
    target: LOCAL,
    transportEnabled: true,
    activeAgent: a,
    fence: f,
    providerSwitchFence: pf,
    stagedTargetSelection: st
  })
const mountSwitch = (id: string, f: Fence, s?: Staged, tf: Fence = 6) => {
  const initialProps: { f: Fence; s?: Staged } = { f, s }
  return renderHook((p) => useSwitch(id, p.f, p.s, tf), { initialProps })
}
const draftOf = (id: string) =>
  readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(id)).targetSelection
const waitAns = () => waitFor(() => expect(mocks.opt?.optionState.optionsAnswerPresent).toBe(true))
const mountCase = async (
  id: string,
  fence: number,
  over: Partial<AgentSessionStatusSummary> = {},
  resolved?: AgentSessionOptionsResult,
  drop = false
) => {
  let resolve!: (v: AgentSessionOptionsResult) => void
  mocks.fence = fence
  mocks.opts.mockImplementation(
    resolved ? () => Promise.resolve(resolved) : () => new Promise((r) => void (resolve = r))
  )
  const hook = renderHook(() => {
    const s = useNativeChatStructuredSessionController({ ...BASE, sessionId: id }, LAUNCH)
    const { providerSwitchFence: pf, hostExecution: he, controller: ct, activeAgent: ag } = s
    return { s, h: useSwitch(id, pf, he.stagedTargetSelection, ct.fence, ag) }
  })
  await waitFor(() => expect(mocks.subs.size).toBeGreaterThan(0))
  act(() => {
    push(id, over, true)
    if (drop) {
      Array.from(mocks.subs).forEach((l) => l.onClose())
    }
  })
  const settle = async (v: AgentSessionOptionsResult) => {
    await act(async () => resolve(v))
    await waitAns()
  }
  return { cur: () => hook.result.current, unmount: hook.unmount, settle, ready: () => resolve }
}
const curPerm = () =>
  mocks.opt
    ? structuredAgentSessionPermissionDescriptor(
        mocks.opt.optionView(mocks.opt.optionState, undefined)
      )
    : null
const expectAsk = () => {
  const d = curPerm()
  expect(d).toMatchObject({ kind: { type: 'select', currentValue: 'ask' }, valueSource: 'applied' })
  expect(d?.activeValue).toBeUndefined()
}
const pickCodex = async (get: () => ReturnType<typeof useNativeChatHarnessSwitch>) => {
  await act(async () => expect(await get()?.switchTo('codex', CODEX.options)).toBe(true))
  expect(get()?.pickedTargetSelection).toEqual(CODEX)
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
    clearNativeChatComposerDraftsForTests()
  })
  it('gates retained cross-agent and round-trip permission modes, avoids catch-up re-reads, and suppresses stale stages', async () => {
    const cross = await mountCase(
      's-cross',
      4,
      {
        ...EDIT,
        hostExecutionOwned: true,
        hostExecutionPhase: 'ready',
        runtimePermission: { fence: 4, mode: 'accept-edits' }
      },
      askOpts('codex', 4),
      true
    )
    await waitAns()
    expect(cross.cur().s.activeAgent).toBe('codex')
    expectAsk()
    cross.unmount()
    const base = { ...EDIT, permissionMode: 'ask' }
    const rtOver = { ...base, runtimePermission: { fence: 6, mode: 'accept-edits' } }
    const rt = await mountCase('s-rt', 6, rtOver, askOpts('claude', 6))
    await waitAns()
    expect(mocks.opt?.optionState.permissionMode).toBe('ask')
    expectAsk()
    const reads = mocks.opts.mock.calls.length
    await act(() => Promise.resolve())
    expect(mocks.opts.mock.calls.length).toBe(reads)
    await act(async () => push('s-rt', { ...base, providerSwitchedAtFence: 6, updatedAt: 2 }))
    expect(mocks.opts.mock.calls.length).toBe(reads)
    expect(curPerm()).toMatchObject({ valueSource: 'dispatched', activeValue: 'accept-edits' })
    rt.unmount()
    const st = await mountCase(
      's-stage',
      6,
      { stagedTargetSelection: CODEX },
      askOpts('antigravity', 6)
    )
    await waitFor(() => expect(st.cur().s.activeAgent).toBe('antigravity'))
    expect(st.cur().s.hostExecution.stagedTargetSelection).toBeUndefined()
  })
  it('clears a consumed pre-switch pick, keeps 6/0 -> 6/6 picks across remount, honors host clears, and revalidates masked drift', async () => {
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
    const picked = (id: string, pf: number, st?: Staged, tf = 6) =>
      mountSwitch(id, pf, st, tf).result.current?.pickedTargetSelection
    const pickThenUnmount = async (id: string, pf: Fence, st?: Staged, tf: Fence = 6) => {
      const m = mountSwitch(id, pf, st, tf)
      await pickCodex(() => m.result.current)
      m.unmount()
    }
    const old = await mountCase('s-draft', 2)
    await pickCodex(() => old.cur().h)
    act(() => push('s-draft', { stagedTargetSelection: CODEX, updatedAt: 2 }))
    expect(old.cur().h?.pickedTargetSelection).toEqual(CODEX)
    mocks.fence = 6
    await old.settle(askOpts('claude', 6))
    const o = old.cur()
    expect(o.s.activeAgent).toBe('claude')
    expect(o.s.hostExecution.stagedTargetSelection).toBeUndefined()
    expect(o.h?.pickedTargetSelection).toBeUndefined()
    expect(o.h?.targetSelection).toEqual({ agent: 'claude' })
    expect(draftOf('s-draft')).toBeUndefined()
    await pickCodex(() => old.cur().h)
    old.unmount()
    expect(picked('s-draft', 6)).toEqual(CODEX)
    const fresh = await mountCase('s-6-0', 6)
    await pickCodex(() => fresh.cur().h)
    await fresh.settle(askOpts('claude', 6))
    const f = fresh.cur()
    expect(f.s.providerSwitchFence).toBe(6)
    expect(f.s.hostExecution.stagedTargetSelection).toBeUndefined()
    expect(f.h?.pickedTargetSelection).toEqual(CODEX)
    expect(f.h?.targetSelection).toEqual(CODEX)
    expect(draftOf('s-6-0')?.agent).toBe('codex')
    fresh.unmount()
    const replay = await mountCase('s-6-0', 6)
    const r = replay.cur()
    expect([r.s.providerSwitchFence, r.s.hostExecution.stagedTargetSelection]).toEqual([0, null])
    expect([r.h?.pickedTargetSelection, draftOf('s-6-0')?.agent]).toEqual([CODEX, 'codex'])
    act(() => push('s-6-0', { providerSwitchedAtFence: 6, updatedAt: 2 }))
    expect(replay.cur().h?.pickedTargetSelection ?? draftOf('s-6-0')).toBeUndefined()
    replay.unmount()
    await pickThenUnmount('s-lease', 0, null, 6)
    expect(picked('s-lease', 0, null, 6)).toBeUndefined()
    const masked = await mountCase('s-masked', 6, { permissionMode: 'ask' })
    await waitFor(() => expect(masked.ready()).toBeDefined())
    await masked.settle(askOpts('claude', 6, 'auto'))
    await waitFor(() => expect(mocks.opt?.optionState.permissionMode).toBe('auto'))
    expect(masked.cur().s.hostExecution.optionStamp).toBe('')
    const reads = mocks.opts.mock.calls.length
    mocks.opts.mockResolvedValue(askOpts('claude', 6))
    await act(async () =>
      push('s-masked', { permissionMode: 'ask', providerSwitchedAtFence: 6, updatedAt: 3 })
    )
    expect(masked.cur().s.hostExecution.providerSwitchedAtFence).toBe(6)
    expect(mocks.opts.mock.calls.length - reads).toBe(1)
    expect(mocks.opt?.optionState.permissionMode).toBe('ask')
    masked.unmount()
    await pickThenUnmount('s-remount', 6)
    const next = mountSwitch('s-remount', 0, null)
    expect(next.result.current?.pickedTargetSelection).toEqual(CODEX)
    next.rerender({ f: 6, s: undefined })
    expect(next.result.current?.pickedTargetSelection).toEqual(CODEX)
    next.rerender({ f: 6, s: null })
    expect(next.result.current?.pickedTargetSelection).toBeUndefined()
    const unk = mountSwitch('s-unk', null, undefined, null)
    await pickCodex(() => unk.result.current)
    unk.rerender({ f: 0 })
    expect(unk.result.current?.pickedTargetSelection).toEqual(CODEX)
    unk.rerender({ f: 6 })
    expect(unk.result.current?.pickedTargetSelection ?? draftOf('s-unk')).toBeUndefined()
    await pickThenUnmount('s-unk-r', null, undefined, null)
    const unkR = mountSwitch('s-unk-r', 0, undefined, null)
    expect(unkR.result.current?.pickedTargetSelection).toEqual(CODEX)
    unkR.rerender({ f: 6 })
    expect(unkR.result.current?.pickedTargetSelection ?? draftOf('s-unk-r')).toBeUndefined()
  })
})
