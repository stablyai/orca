// @vitest-environment happy-dom
import { useMemo } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent as Ev,
  AgentSessionStatusSummary as Sum
} from '#shared/agent-session/agent-session-wire'
import type { AgentSessionOptionsResult as OptRes } from '#shared/agent-session/options/protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog as seedCatalog } from '#shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { structuredAgentSessionPermissionDescriptor as permDesc } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { resetStructuredAgentSessionStatusFeedsForTests as resetFeeds } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { useNativeChatProvisionalLaunch } from './host-access/use-native-chat-provisional-launch'
import * as draftApi from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import * as draftMem from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { nativeChatComposerDraftWriteSettled as writeSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import * as draftStore from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { hydrateNativeChatComposerDrafts as hydrateDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { clearNativeChatComposerDraftsForTests as clearDrafts } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { structuredAgentSessionDraftScopeKey as scopeOf } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { useNativeChatHarnessSwitch } from './session/options/structured/use-native-chat-harness-switch'
import { useStructuredAgentSessionOptionState } from './session/options/structured/use-structured-agent-session-option-state'
import * as ctrl from './use-native-chat-structured-session-controller'

type Fence = number | null
type Listener = { onEvent: (e: Ev) => void; onClose: () => void }
type SubArgs = [unknown, Listener['onEvent'], unknown, Listener['onClose']]
type Sa = { agent: string; sessionId: string; target: RuntimeClientTarget }
type Staged = Parameters<typeof useNativeChatHarnessSwitch>[0]['stagedTargetSelection']
type SwCtrl = ReturnType<typeof useNativeChatHarnessSwitch>
type OptState = ReturnType<typeof useStructuredAgentSessionOptionState>
const mocks = vi.hoisted(() => {
  const state: { fence: Fence; opt: OptState | null } = { fence: 4, opt: null }
  const opts = vi.fn<() => Promise<OptRes>>()
  const setTarget = vi.fn<() => Promise<{ ok: boolean }>>(() => Promise.resolve({ ok: true }))
  return Object.assign(state, { subs: new Set<Listener>(), opts, setTarget })
})
const LOCAL: RuntimeClientTarget = { kind: 'local' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controller only reads transportEnabled and launch.
const LAUNCH = { transportEnabled: true } as ReturnType<typeof useNativeChatProvisionalLaunch>
const O1 = { newLaunch: false, seedsModel: false, providerVisible: true, readsBeforeStart: true }
const O2 = { turnId: null, unloadedTurnRevisions: undefined, transportEnabled: true }
const O0 = { ...O1, ...O2, providerStarting: false, hostOptionStamp: '' }

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: (...[, onEvent, , onClose]: SubArgs) => {
    const e = { onEvent, onClose }
    return (mocks.subs.add(e), Promise.resolve({ unsubscribe: () => mocks.subs.delete(e) }))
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
  useStructuredAgentSession: (a: Sa) => {
    const optionCatalog = useMemo(() => seedCatalog(a.agent), [a.agent])
    const s = { ...O0, ...a, optionCatalog, identity: `${a.agent}:${a.sessionId}` }
    mocks.opt = useStructuredAgentSessionOptionState({ ...s, fence: mocks.fence })
    return { fence: mocks.fence, prompts: [] }
  }
}))

const EDIT = { launchPermissionMode: 'accept-edits', runningPermissionMode: 'accept-edits' }
const CODEX = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
const CODEX2 = { agent: 'codex', options: { model: 'gpt-6.3-astra' } }
const AGY = { agent: 'antigravity' }
const [NONE, KEPT] = [
  [undefined, { agent: 'claude' }, undefined],
  [CODEX, CODEX, 'codex']
]
const BASE = { tabId: 't', agent: 'claude' as const, target: LOCAL, isVisible: true }
const S0 = { workspaceId: 'w', agent: 'claude' as const, providerSwitchedAtFence: 0 }
const S1 = { status: 'idle' as const, latestPrompt: '', updatedAt: 1 }
const C0 = { ultracode: false, fastMode: false, interactionMode: 'default' as const }
const push = (id: string, over: Partial<Sum> = {}, snap = false) => {
  const s: Sum = { ...S0, ...S1, sessionId: id, ...over }
  mocks.subs.forEach((l) =>
    l.onEvent(snap ? { type: 'snapshot', sessions: [s] } : { type: 'status', session: s })
  )
}
const askOpts = (agent: string, pf: number, permissionMode = 'ask'): OptRes => {
  const current = { ...C0, permissionMode }
  return { steering: 'inject', models: [], agent, providerSwitchedAtFence: pf, current }
}
const useSw = (id: string, pf: Fence, st?: Staged, fence: Fence = 6, ag = 'claude') => {
  const a = { target: LOCAL, transportEnabled: true, sessionId: id, activeAgent: ag, fence }
  return useNativeChatHarnessSwitch({ ...a, providerSwitchFence: pf, stagedTargetSelection: st })
}
const mountSw = (id: string, f: Fence, s?: Staged, tf: Fence = 6) => {
  const initialProps: { f: Fence; s?: Staged; tf?: Fence } = { f, s, tf }
  return renderHook((p) => useSw(id, p.f, p.s, p.tf ?? tf), { initialProps })
}
const draftOf = (id: string) => draftApi.readNativeChatComposerDraft(scopeOf(id)).targetSelection
const waitAns = () => waitFor(() => expect(mocks.opt?.optionState.optionsAnswerPresent).toBe(true))
const pickCodex = async (get: () => SwCtrl) => {
  await act(async () => expect(await get()?.switchTo('codex', CODEX.options)).toBe(true))
  expect(get()?.pickedTargetSelection).toEqual(CODEX)
}
async function mountCase(id: string, f: number, ov: Partial<Sum> = {}, res?: OptRes, drop = false) {
  let resolve!: (v: OptRes) => void
  mocks.fence = f
  const fn = res ? () => Promise.resolve(res) : () => new Promise<OptRes>((r) => void (resolve = r))
  mocks.opts.mockImplementation(fn)
  const cfg = { ...BASE, isFocusedGroup: true, sessionId: id }
  const hook = renderHook(() => {
    const s = ctrl.useNativeChatStructuredSessionController(cfg, LAUNCH)
    const { providerSwitchFence: pf, hostExecution: he, controller: ct, activeAgent: ag } = s
    return { s, h: useSw(id, pf, he.stagedTargetSelection, ct.fence, ag) }
  })
  await waitFor(() => expect(mocks.subs.size).toBeGreaterThan(0))
  act(() => (push(id, ov, true), void (drop && [...mocks.subs].forEach((l) => l.onClose()))))
  const settle = async (v: OptRes) => (await act(async () => resolve(v)), await waitAns())
  const cur = () => hook.result.current
  const pick = () => pickCodex(() => cur().h)
  return { cur, unmount: hook.unmount, settle, ready: () => resolve, pick }
}
const curPerm = () =>
  mocks.opt ? permDesc(mocks.opt.optionView(mocks.opt.optionState, undefined)) : null
const expectAsk = (a: unknown, b: unknown) => {
  const d = curPerm()
  expect([a, d?.valueSource, d?.activeValue]).toEqual([b, 'applied', undefined])
  expect(d?.kind).toMatchObject({ type: 'select', currentValue: 'ask' })
}
const pOf = (m: ReturnType<typeof mountSw>) => m.result.current?.pickedTargetSelection
const pAt = (m: ReturnType<typeof mountSw>, f: Fence, s?: Staged) => (m.rerender({ f, s }), pOf(m))
const sel = (h: SwCtrl) => [h?.pickedTargetSelection, h?.targetSelection]
const sw = (m: ReturnType<typeof mountSw>, a: string, o?: Record<string, string>) =>
  act(() => m.result.current!.switchTo(a, o))
const snap = (c: Awaited<ReturnType<typeof mountCase>>, id: string) => {
  const { s, h } = c.cur()
  return [
    s.providerSwitchFence,
    s.hostExecution.stagedTargetSelection,
    ...sel(h),
    draftOf(id)?.agent
  ]
}
const end = (c: { unmount(): void }, a: unknown, b: unknown) => (expect(a).toEqual(b), c.unmount())
const mountPicked = async (id: string, f = 6) => {
  const c = await mountCase(id, f)
  return (await c.pick(), c)
}

describe('resolveStructuredSessionActiveAgent', () => {
  it('orders status vs observed by switch fence, breaks ties to status, keeps legacy untagged status, and falls back to Home then tab', () => {
    const r = (a: string | null, f: Fence, o?: [string, number], h: string | null = null) => {
      const observed = o ? { agent: o[0], providerSwitchedAtFence: o[1] } : null
      const p = { statusAgent: a, statusSwitchFence: f, observed, homeAgent: h, tabAgent: 'claude' }
      return ctrl.resolveStructuredSessionActiveAgent(p)
    }
    const g1 = [r('claude', 0, ['antigravity', 2]), r('antigravity', 2, ['codex', 4])]
    const g2 = [r('claude', 4, ['codex', 4]), r(null, null, ['codex', 4], 'claude')]
    const g3 = [r('claude', null, ['antigravity', 2], 'codex'), r(null, null, undefined, AGY.agent)]
    const got = [...g1, ...g2, ...g3, r(null, null)].join(',')
    expect(got).toBe('antigravity,codex,claude,codex,claude,antigravity,claude')
  })
})

describe('superseded status gating', () => {
  let mem: ReturnType<typeof draftStore.createMemoryNativeChatComposerDraftStorage>
  const parseDraft = draftStore.parseStoredNativeChatComposerDraft
  const restore = async (id: string) => {
    const key = scopeOf(id)
    expect(await writeSettled(key)).toBe(true)
    const r = parseDraft(await mem.read(key))!
    expect([r.targetSelection, r.targetSelection === draftOf(id)]).toEqual([draftOf(id), false])
    return (draftMem.installNativeChatDraftRecord(key, r), r)
  }
  beforeEach(async () => {
    mem = draftStore.createMemoryNativeChatComposerDraftStorage()
    return (draftStore.setNativeChatComposerDraftStorageForTests(mem), hydrateDrafts())
  })
  afterEach(() => {
    const fns = [cleanup, vi.restoreAllMocks, resetFeeds, clearDrafts, () => mocks.subs.clear()]
    fns.forEach((f) => f())
    mocks.opts.mockReset()
    mocks.setTarget.mockReset().mockResolvedValue({ ok: true })
    Object.assign(mocks, { fence: 4, opt: null })
  })
  it('gates retained cross-agent and round-trip permission modes, avoids catch-up re-reads, and suppresses stale stages', async () => {
    const c0 = { ...EDIT, hostExecutionOwned: true as const, hostExecutionPhase: 'ready' as const }
    const c1 = { ...c0, runtimePermission: { fence: 4, mode: 'accept-edits' } }
    const cross = await mountCase('s-cross', 4, c1, askOpts('codex', 4), true)
    await waitAns()
    expectAsk(cross.cur().s.activeAgent, 'codex')
    cross.unmount()
    const base = { ...EDIT, permissionMode: 'ask' }
    const rtOv = { ...base, runtimePermission: { fence: 6, mode: 'accept-edits' } }
    const rt = await mountCase('s-rt', 6, rtOv, askOpts('claude', 6))
    await waitAns()
    expectAsk(mocks.opt?.optionState.permissionMode, 'ask')
    const reads = mocks.opts.mock.calls.length
    await act(() => Promise.resolve())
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
      return (await pickCodex(() => m.result.current), m.unmount())
    }
    const old = await mountPicked('s-draft', 2)
    act(() => push('s-draft', { stagedTargetSelection: CODEX, updatedAt: 2 }))
    expect(old.cur().h?.pickedTargetSelection).toEqual(CODEX)
    mocks.fence = 6
    await old.settle(askOpts('claude', 6))
    const os = [old.cur().s.activeAgent, ...snap(old, 's-draft').slice(1)]
    expect(os).toEqual(['claude', undefined, ...NONE])
    await old.pick()
    old.unmount()
    expect(picked('s-draft', 6)).toEqual(CODEX)
    const fresh = await mountPicked('s-6-0')
    draftApi.updateNativeChatComposerDraft(scopeOf('s-6-0'), { text: 'keep me' }, 'immediate')
    await fresh.settle(askOpts('claude', 6))
    end(fresh, snap(fresh, 's-6-0'), [6, undefined, ...KEPT])
    expect((await restore('s-6-0')).text).toBe('keep me')
    const writes = vi.spyOn(mem, 'write')
    const replay = await mountCase('s-6-0', 6)
    expect(snap(replay, 's-6-0')).toEqual([0, null, ...KEPT])
    await replay.settle(askOpts('claude', 6))
    expect([await writeSettled(scopeOf('s-6-0')), writes.mock.calls.length]).toEqual([true, 0])
    act(() => push('s-6-0', { providerSwitchedAtFence: 6, updatedAt: 2 }))
    end(replay, replay.cur().h?.pickedTargetSelection ?? draftOf('s-6-0'), undefined)
    await pickOut('s-lease', 0, null, 6)
    expect(picked('s-lease', 0, null, 6)).toBeUndefined()
    const masked = await mountCase('s-masked', 6, { permissionMode: 'ask' })
    await waitFor(() => expect(masked.ready()).toBeDefined())
    await masked.settle(askOpts('claude', 6, 'auto'))
    await waitFor(() => expect(mocks.opt?.optionState.permissionMode).toBe('auto'))
    const reads = mocks.opts.mock.calls.length
    mocks.opts.mockResolvedValue(askOpts('claude', 6))
    const stampBefore = masked.cur().s.hostExecution.optionStamp
    const p3 = { permissionMode: 'ask', providerSwitchedAtFence: 6, updatedAt: 3 }
    await act(async () => push('s-masked', p3))
    const mh = masked.cur().s.hostExecution.providerSwitchedAtFence
    const pm = mocks.opt?.optionState.permissionMode
    end(masked, [stampBefore, mh, mocks.opts.mock.calls.length - reads, pm], ['', 6, 1, 'ask'])
    await pickOut('s-remount', 6)
    const next = mountSw('s-remount', 0, null)
    const got = [pOf(next), pAt(next, 6, undefined), pAt(next, 6, null)]
    expect(got).toEqual([CODEX, CODEX, undefined])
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
    expect([await sw(tm, 'codex', CODEX.options), err.mock.calls.length]).toEqual([false, 1])
    tm.rerender({ f: 0, s: null, tf: 3 })
    const before = dismiss.mock.calls.length
    tm.unmount()
    expect([before, dismiss.mock.calls.length]).toEqual([0, 1])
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
    end(late.m, [...sel(late.m.result.current), pAt(late.m, 6, AGY)], [CODEX, CODEX, AGY])
    const keep = startClear('s-clr-keep')
    expect(await sw(keep.m, 'antigravity')).toBe(true)
    await keep.done()
    end(keep.m, [pOf(keep.m), draftOf('s-clr-keep')?.agent], [AGY, 'antigravity'])
    const early = mountSw('s-clr-early', null, CODEX, null)
    const r0 = [await sw(early, 'claude'), pOf(early), pAt(early, 0, CODEX)]
    expect(r0).toEqual([true, undefined, undefined])
    early.rerender({ f: 6, s: CODEX })
    expect([...sel(early.result.current), pAt(early, 6, AGY)]).toEqual([CODEX, CODEX, AGY])
  })
  it('restores 6/6 and 2/0 picks on live reconnect and preserves fences across foreign text adoption only', async () => {
    const check = async (c: Awaited<ReturnType<typeof mountCase>>, id: string, exp: unknown) => {
      await c.settle(askOpts('claude', 6))
      end(c, snap(c, id).slice(2), exp)
    }
    const cs = [
      [6, 6, 6, KEPT],
      [6, 6, 0, KEPT],
      [0, 2, 0, NONE]
    ] as const
    for (const [pf, tf, init, exp] of cs) {
      const id = `s-r-${pf}-${tf}-${init}`
      const first = mountSw(id, pf, undefined, tf)
      await pickCodex(() => first.result.current)
      first.unmount()
      await restore(id)
      const ov = { providerSwitchedAtFence: init, stagedTargetSelection: CODEX }
      const c = await mountCase(id, 6, ov)
      expect(c.cur().h?.pickedTargetSelection).toEqual(CODEX)
      await check(c, id, exp)
    }
    const send = async (key: string, next: draftStore.StoredNativeChatComposerDraft) => {
      await mem.write(key, next)
      const ch = new BroadcastChannel('orca-native-chat-composer-drafts')
      const notify = (r: () => void) => {
        const u = draftMem.subscribeToNativeChatComposerDraft(key, () => (u(), r()))
        ch.postMessage({ scopeKey: key })
      }
      return (await act(() => new Promise<void>(notify)), ch.close())
    }
    const adopt = async (id: string, u = false, t?: Record<string, unknown>, clr = false) => {
      const [c, key] = [await mountPicked(id), scopeOf(id)]
      act(() => push(id, { stagedTargetSelection: CODEX, updatedAt: 2 }))
      expect(await writeSettled(key)).toBe(true)
      const [prev, ov] = [draftOf(id), t ? { targetSelection: t } : {}]
      const p = parseDraft({ ...draftMem.records.get(key), text: 'fx', savedAt: 1000, ...ov })!
      void (u && c.unmount())
      if (clr) {
        await send(key, { text: 'cleared', images: [], savedAt: 999 })
        expect(draftOf(id)).toBeUndefined()
      }
      await send(key, p)
      expect(draftOf(id)).not.toBe(prev)
      return u ? mountCase(id, 6, { stagedTargetSelection: CODEX, updatedAt: 3 }) : c
    }
    const pairs = [
      ['s-adopt-m', false],
      ['s-adopt-u', true]
    ] as const
    for (const [id, u] of pairs) {
      const c = await adopt(id, u)
      expect(c.cur().h?.pickedTargetSelection).toEqual(CODEX)
      await c.settle(askOpts('claude', 6))
      end(c, snap(c, id), [6, undefined, ...KEPT])
    }
    const origin = { pickedOnHost: 'local', pickedFromAgent: 'claude' }
    const diff = await adopt('s-adopt-diff', false, { ...CODEX2, ...origin })
    expect(draftOf('s-adopt-diff')?.options).toEqual(CODEX2.options)
    await check(diff, 's-adopt-diff', NONE)
    const cleared = await adopt('s-adopt-clear', true, { ...CODEX, ...origin }, true)
    expect(cleared.cur().h?.pickedTargetSelection).toEqual(CODEX)
    await check(cleared, 's-adopt-clear', NONE)
  })
})
