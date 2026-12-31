// @vitest-environment happy-dom
import { useMemo } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { AgentSessionOptionsResult as OptRes } from '#shared/agent-session/options/protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog as seedCatalog } from '#shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { structuredAgentSessionPermissionDescriptor as permDesc } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'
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
type Over = Partial<AgentSessionStatusSummary>
type Listener = { onEvent: (e: AgentSessionStatusEvent) => void; onClose: () => void }
type SubArgs = [unknown, Listener['onEvent'], unknown, Listener['onClose']]
type OptArgs = Parameters<typeof useStructuredAgentSessionOptionState>[0]
type Staged = Parameters<typeof useNativeChatHarnessSwitch>[0]['stagedTargetSelection']
type SwCtrl = ReturnType<typeof useNativeChatHarnessSwitch>
type Mocks = {
  subs: Set<Listener>
  opts: ReturnType<typeof vi.fn<() => Promise<OptRes>>>
  setTarget: ReturnType<typeof vi.fn<() => Promise<{ ok: boolean }>>>
  fence: Fence
  opt: ReturnType<typeof useStructuredAgentSessionOptionState> | null
}
const mocks = vi.hoisted((): Mocks => ({
  subs: new Set(),
  opts: vi.fn(),
  setTarget: vi.fn(() => Promise.resolve({ ok: true })),
  fence: 4,
  opt: null
}))
const LOCAL: RuntimeClientTarget = { kind: 'local' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controller only reads transportEnabled and launch.
const LAUNCH = { transportEnabled: true } as ReturnType<typeof useNativeChatProvisionalLaunch>
const O1 = { newLaunch: false, seedsModel: false, providerVisible: true, readsBeforeStart: true }
const O2 = { turnId: null, unloadedTurnRevisions: undefined, transportEnabled: true }
const O0 = { ...O1, ...O2, providerStarting: false, hostOptionStamp: '' }

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: (...[, onEvent, , onClose]: SubArgs) => {
    const e = { onEvent, onClose }
    mocks.subs.add(e)
    return Promise.resolve({ unsubscribe: () => mocks.subs.delete(e) })
  }
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (_t: unknown, m: string) =>
    m === 'agentSession.options' ? mocks.opts() : mocks.setTarget()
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
    const optionCatalog = useMemo(() => seedCatalog(a.agent), [a.agent])
    const st = {
      ...O0,
      ...a,
      optionCatalog,
      identity: `${a.agent}:${a.sessionId}`,
      fence: mocks.fence
    }
    mocks.opt = useStructuredAgentSessionOptionState(st)
    return { fence: mocks.fence, prompts: [] }
  }
}))

const EDIT = { launchPermissionMode: 'accept-edits', runningPermissionMode: 'accept-edits' }
const CODEX = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
const AGY = { agent: 'antigravity' }
const BASE = { tabId: 't', agent: 'claude' as const, target: LOCAL, isVisible: true }
const S0 = { workspaceId: 'w', agent: 'claude' as const, providerSwitchedAtFence: 0 }
const S1 = { status: 'idle' as const, latestPrompt: '', updatedAt: 1 }
const C0 = { ultracode: false, fastMode: false, interactionMode: 'default' as const }
const A0 = { steering: 'inject' as const, models: [] }
const SW0 = { target: LOCAL, transportEnabled: true }
const push = (id: string, over: Over = {}, snap = false) => {
  const s: AgentSessionStatusSummary = { ...S0, ...S1, sessionId: id, ...over }
  const ev: AgentSessionStatusEvent = snap
    ? { type: 'snapshot', sessions: [s] }
    : { type: 'status', session: s }
  mocks.subs.forEach((l) => l.onEvent(ev))
}
const askOpts = (agent: string, pf: number, permissionMode = 'ask'): OptRes => {
  const current = { ...C0, permissionMode }
  return { ...A0, agent, providerSwitchedAtFence: pf, current }
}
const useSw = (id: string, pf: Fence, st?: Staged, fence: Fence = 6, ag = 'claude') => {
  const a = { ...SW0, sessionId: id, activeAgent: ag, fence, providerSwitchFence: pf }
  return useNativeChatHarnessSwitch({ ...a, stagedTargetSelection: st })
}
const mountSw = (id: string, f: Fence, s?: Staged, tf: Fence = 6) => {
  const initialProps: { f: Fence; s?: Staged; tf?: Fence } = { f, s, tf }
  return renderHook((p) => useSw(id, p.f, p.s, p.tf ?? tf), { initialProps })
}
const draftOf = (id: string) =>
  readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(id)).targetSelection
const waitAns = () => waitFor(() => expect(mocks.opt?.optionState.optionsAnswerPresent).toBe(true))
const mountCase = async (id: string, f: number, ov: Over = {}, res?: OptRes, drop = false) => {
  let resolve!: (v: OptRes) => void
  mocks.fence = f
  const fn = res ? () => Promise.resolve(res) : () => new Promise<OptRes>((r) => void (resolve = r))
  mocks.opts.mockImplementation(fn)
  const cfg = { ...BASE, isFocusedGroup: true, sessionId: id }
  const hook = renderHook(() => {
    const s = useNativeChatStructuredSessionController(cfg, LAUNCH)
    const { providerSwitchFence: pf, hostExecution: he, controller: ct, activeAgent: ag } = s
    return { s, h: useSw(id, pf, he.stagedTargetSelection, ct.fence, ag) }
  })
  await waitFor(() => expect(mocks.subs.size).toBeGreaterThan(0))
  act(() => (push(id, ov, true), void (drop && [...mocks.subs].forEach((l) => l.onClose()))))
  const settle = async (v: OptRes) => (await act(async () => resolve(v)), await waitAns())
  return { cur: () => hook.result.current, unmount: hook.unmount, settle, ready: () => resolve }
}
const curPerm = () =>
  mocks.opt ? permDesc(mocks.opt.optionView(mocks.opt.optionState, undefined)) : null
const expectAsk = () => {
  const d = curPerm()
  expect(d).toMatchObject({ kind: { type: 'select', currentValue: 'ask' }, valueSource: 'applied' })
  expect(d?.activeValue).toBeUndefined()
}
const pickCodex = async (get: () => SwCtrl) => {
  await act(async () => expect(await get()?.switchTo('codex', CODEX.options)).toBe(true))
  expect(get()?.pickedTargetSelection).toEqual(CODEX)
}
const pOf = (m: ReturnType<typeof mountSw>) => m.result.current?.pickedTargetSelection
const pAt = (m: ReturnType<typeof mountSw>, f: Fence, s?: Staged) => (m.rerender({ f, s }), pOf(m))
const sel = (h: SwCtrl) => [h?.pickedTargetSelection, h?.targetSelection]
const sw = (m: ReturnType<typeof mountSw>, a: string, o?: Record<string, string>) =>
  act(() => m.result.current!.switchTo(a, o))

describe('resolveStructuredSessionActiveAgent', () => {
  it('orders status vs observed by switch fence, breaks ties to status, keeps legacy untagged status, and falls back to Home then tab', () => {
    const r = (a: string | null, f: Fence, o?: [string, number], h: string | null = null) => {
      const observed = o ? { agent: o[0], providerSwitchedAtFence: o[1] } : null
      const p = { statusAgent: a, statusSwitchFence: f, observed, homeAgent: h, tabAgent: 'claude' }
      return resolveStructuredSessionActiveAgent(p)
    }
    const got = [
      r('claude', 0, ['antigravity', 2]),
      r('antigravity', 2, ['codex', 4]),
      r('claude', 4, ['codex', 4]),
      r(null, null, ['codex', 4], 'claude'),
      r('claude', null, ['antigravity', 2], 'codex'),
      r(null, null, undefined, 'antigravity'),
      r(null, null)
    ]
    expect(got.join(',')).toBe('antigravity,codex,claude,codex,claude,antigravity,claude')
  })
})

describe('superseded status gating', () => {
  beforeEach(async () => {
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    mocks.subs.clear()
    mocks.opts.mockReset()
    mocks.setTarget.mockReset().mockResolvedValue({ ok: true })
    Object.assign(mocks, { fence: 4, opt: null })
    resetStructuredAgentSessionStatusFeedsForTests()
    clearNativeChatComposerDraftsForTests()
  })
  it('gates retained cross-agent and round-trip permission modes, avoids catch-up re-reads, and suppresses stale stages', async () => {
    const c0 = { ...EDIT, hostExecutionOwned: true as const, hostExecutionPhase: 'ready' as const }
    const c1 = { ...c0, runtimePermission: { fence: 4, mode: 'accept-edits' } }
    const cross = await mountCase('s-cross', 4, c1, askOpts('codex', 4), true)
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
      askOpts(AGY.agent, 6)
    )
    await waitFor(() => expect(st.cur().s.activeAgent).toBe('antigravity'))
    expect(st.cur().s.hostExecution.stagedTargetSelection).toBeUndefined()
  })
  it('clears a consumed pre-switch pick, keeps 6/0 -> 6/6 picks across remount, honors host clears, and revalidates masked drift', async () => {
    const picked = (id: string, pf: number, st?: Staged, tf = 6) => pOf(mountSw(id, pf, st, tf))
    const pickOut = async (id: string, pf: Fence, st?: Staged, tf: Fence = 6) => {
      const m = mountSw(id, pf, st, tf)
      await pickCodex(() => m.result.current)
      m.unmount()
    }
    const old = await mountCase('s-draft', 2)
    await pickCodex(() => old.cur().h)
    act(() => push('s-draft', { stagedTargetSelection: CODEX, updatedAt: 2 }))
    expect(old.cur().h?.pickedTargetSelection).toEqual(CODEX)
    mocks.fence = 6
    await old.settle(askOpts('claude', 6))
    const { s: os, h: oh } = old.cur()
    expect([os.activeAgent, os.hostExecution.stagedTargetSelection]).toEqual(['claude', undefined])
    expect([...sel(oh), draftOf('s-draft')]).toEqual([undefined, { agent: 'claude' }, undefined])
    await pickCodex(() => old.cur().h)
    old.unmount()
    expect(picked('s-draft', 6)).toEqual(CODEX)
    const fresh = await mountCase('s-6-0', 6)
    await pickCodex(() => fresh.cur().h)
    await fresh.settle(askOpts('claude', 6))
    const { s: fs, h: fh } = fresh.cur()
    expect([fs.providerSwitchFence, fs.hostExecution.stagedTargetSelection]).toEqual([6, undefined])
    expect([...sel(fh), draftOf('s-6-0')?.agent]).toEqual([CODEX, CODEX, 'codex'])
    fresh.unmount()
    const replay = await mountCase('s-6-0', 6)
    const { s: rs, h: rh } = replay.cur()
    expect([rs.providerSwitchFence, rs.hostExecution.stagedTargetSelection]).toEqual([0, null])
    expect([rh?.pickedTargetSelection, draftOf('s-6-0')?.agent]).toEqual([CODEX, 'codex'])
    act(() => push('s-6-0', { providerSwitchedAtFence: 6, updatedAt: 2 }))
    expect(replay.cur().h?.pickedTargetSelection ?? draftOf('s-6-0')).toBeUndefined()
    replay.unmount()
    await pickOut('s-lease', 0, null, 6)
    expect(picked('s-lease', 0, null, 6)).toBeUndefined()
    const masked = await mountCase('s-masked', 6, { permissionMode: 'ask' })
    await waitFor(() => expect(masked.ready()).toBeDefined())
    await masked.settle(askOpts('claude', 6, 'auto'))
    await waitFor(() => expect(mocks.opt?.optionState.permissionMode).toBe('auto'))
    expect(masked.cur().s.hostExecution.optionStamp).toBe('')
    const reads = mocks.opts.mock.calls.length
    mocks.opts.mockResolvedValue(askOpts('claude', 6))
    const p3 = { permissionMode: 'ask', providerSwitchedAtFence: 6, updatedAt: 3 }
    await act(async () => push('s-masked', p3))
    const mh = masked.cur().s.hostExecution.providerSwitchedAtFence
    const pm = mocks.opt?.optionState.permissionMode
    expect([mh, mocks.opts.mock.calls.length - reads, pm]).toEqual([6, 1, 'ask'])
    masked.unmount()
    await pickOut('s-remount', 6)
    const next = mountSw('s-remount', 0, null)
    expect([pOf(next), pAt(next, 6, undefined), pAt(next, 6, null)]).toEqual([
      CODEX,
      CODEX,
      undefined
    ])
    const unk = mountSw('s-unk', null, undefined, null)
    await pickCodex(() => unk.result.current)
    expect([pAt(unk, 0), pAt(unk, 6) ?? draftOf('s-unk')]).toEqual([CODEX, undefined])
    await pickOut('s-unk-r', null, undefined, null)
    const unkR = mountSw('s-unk-r', 0, undefined, null)
    expect([pOf(unkR), pAt(unkR, 6) ?? draftOf('s-unk-r')]).toEqual([CODEX, undefined])
  })
  it('keeps failed switch toast across transport fence advances', async () => {
    const err = vi.spyOn(toast, 'error').mockReturnValue('toast-1')
    const dismiss = vi.spyOn(toast, 'dismiss').mockImplementation(() => 'toast-1')
    mocks.setTarget.mockResolvedValueOnce({ ok: false })
    const tm = mountSw('s-toast', 0, null, 2)
    expect(await sw(tm, 'codex', CODEX.options)).toBe(false)
    expect([err.mock.calls.length, dismiss.mock.calls.length]).toEqual([1, 0])
    tm.rerender({ f: 0, s: null, tf: 3 })
    expect(dismiss).not.toHaveBeenCalled()
    tm.unmount()
    expect(dismiss).toHaveBeenCalledTimes(1)
  })
  it('releases unknown-fence clears on provider fence advance for early and late replies', async () => {
    const startClear = (id: string) => {
      let resolve!: (v: { ok: boolean }) => void
      mocks.setTarget.mockImplementationOnce(() => new Promise((r) => void (resolve = r)))
      const m = mountSw(id, null, undefined, null)
      let pending!: Promise<boolean> | undefined
      act(() => void (pending = m.result.current?.switchTo('claude')))
      m.rerender({ f: 0 })
      m.rerender({ f: 6, s: CODEX })
      const done = () => act(async () => (resolve({ ok: true }), expect(await pending).toBe(false)))
      return { m, done }
    }
    const late = startClear('s-clr-late')
    expect(sel(late.m.result.current)).toEqual([CODEX, CODEX])
    await late.done()
    expect([...sel(late.m.result.current), pAt(late.m, 6, AGY)]).toEqual([CODEX, CODEX, AGY])
    late.m.unmount()
    const keep = startClear('s-clr-keep')
    expect(await sw(keep.m, 'antigravity')).toBe(true)
    await keep.done()
    expect([pOf(keep.m), draftOf('s-clr-keep')?.agent]).toEqual([AGY, 'antigravity'])
    keep.m.unmount()
    const early = mountSw('s-clr-early', null, CODEX, null)
    expect(await sw(early, 'claude')).toBe(true)
    expect([pOf(early), pAt(early, 0, CODEX)]).toEqual([undefined, undefined])
    early.rerender({ f: 6, s: CODEX })
    expect([...sel(early.result.current), pAt(early, 6, AGY)]).toEqual([CODEX, CODEX, AGY])
  })
})
