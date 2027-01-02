// @vitest-environment happy-dom
// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, merged failures, reconnect resets, and stale toggle aliases.
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef, type RefObject } from 'react'
import { afterEach, describe, it } from 'vitest'
import type { NativeChatMessage as Msg } from '#shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem as JItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent as SubEv } from '#shared/agent-session/agent-session-wire'
import { startStructuredAgentSessionLiveRead } from '#shared/agent-session/view/live-read/structured-agent-session-live-read'
import { nativeChatTurnMembership } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { createStructuredAgentSessionReadSnapshotStore } from '@/runtime/native-chat/session-read/structured-agent-session-read-snapshot-store'
import type { NativeChatTranscriptSlot as Slot } from './native-chat-transcript-slots'
import { nativeChatBotFoldCount, nativeChatBotFoldKey } from './native-chat-bot-chat-folds'
import { nativeChatSlotJoinsActivityAbove } from './native-chat-activity-row-joins'
import * as I from './native-chat-transcript-input'
import * as P from './use-native-chat-painted-suffix-cut'
import { useNativeChatTurnFoldMotion } from '../turns/use-native-chat-turn-fold-motion'
import * as K from '../../messages/disclosure/native-chat-expanded-keys'
import * as C from './use-native-chat-folded-cut-turn'
import * as F from './__tests__/native-chat-bot-chat-folds-fixture'

const { eq, mk, noSet, ok, sOf, noTurns, bounds, txt, msg, plain, autoRun, autoOpener, upd } = F
const { toolCall, toolRow, worked, done, partCut, commitOf, build, msgSlots, drawsId } = F
const [noop, idsOf] = [() => {}, (r: readonly Msg[]) => new Set(r.map((m) => m.id))]
const seqUpd = (p: string, s: number, n: number) => mk(n, (i) => upd(`${p}-${i + 1}`, s + i))
const actsFor = [{ kind: 'owner' as const }]
const failRow = (id: string, seq: number, runId: string) => {
  const f1 = { run: autoRun(runId), actsFor, error: 'Busy', text: `F ${runId}`, at: seq * 1000 }
  return msg(id, seq, { role: 'user', blocks: txt(`F ${runId}`), automationRunNotStarted: f1 })
}
const jItem = (itemId: string, sequence: number, body?: JItem['body'], tid?: string): JItem => {
  const turnScope: JItem['turnScope'] = tid ? { kind: 'turn', turnItemId: tid } : { kind: 'thread' }
  const b = body ?? { kind: 'message' as const, role: 'assistant' as const, blocks: txt(itemId) }
  return { itemId, revision: 1, sequence, observedAt: sequence, turnScope, body: b }
}
const seqJ = (p: string, s: number, n: number) => mk(n, (i) => jItem(`${p}-${s + i}`, s + i))
const buildA = (m: readonly Msg[], turnKeys: readonly (string | undefined)[], o?: object) =>
  build(m, { turnKeys, turnStatuses: done({ A: 2 }), ...o })
const foldSlots = (s: readonly { kind: string }[]) => msgSlots(s).filter((x) => !!x.updates)
const foldCounts = (s: readonly { kind: string }[]) =>
  foldSlots(s).map((x) => nativeChatBotFoldCount(x.updates!))
const cur = (sequence: number) => ({ epoch: 'e1', sequence })
const p0 = { sessionId: 's1', epoch: 'e1', removedItemIds: [], submissions: [], hasNewer: false }
const pageOf = (items: JItem[], direction: 'tail' | 'before', seq: number) => {
  const [lo, hi] = [cur(items[0]!.sequence), cur(items.at(-1)!.sequence)]
  const window = { oldest: lo, newest: hi, nextCursor: lo }
  return { ...p0, direction, liveCursor: cur(seq), items, hasOlder: direction === 'tail', window }
}
const batchEv = (seq: number, items: JItem[] = []): SubEv => {
  const batch = { cursor: cur(seq), items, removedItemIds: [], submissions: [] }
  return { type: 'batch', sessionId: 's1', batch }
}
const painter = (k: string) => {
  const cut = I.createPaintedSuffixCut()
  return (rows: readonly Msg[]) => {
    const [ids, o] = [idsOf(rows), commitOf(rows, { readCurrent: false })]
    const { slots } = build(rows, { paintedCut: cut.read(k, ids) })
    return (cut.commit(k, ids, o), slots)
  }
}
type Sess = { olderHistoryGeneration: number; transcriptGeneration: number; readCurrent?: boolean }
type StepA = { tkKey?: string; rows: readonly Msg[]; st?: Record<string, number>; p?: string }
type StepB = { cut?: string; older?: boolean; scrollRef?: RefObject<HTMLDivElement | null> }
type HookStep = StepA & StepB & { session?: Sess; turnKeys?: readonly (string | undefined)[] }
const s0Def = { olderHistoryGeneration: 0, transcriptGeneration: 0 }
const mDef = { isVisible: true, isWorking: false, liveTurnKey: undefined, reading: false }
const usePaintedHook = (s: HookStep) => {
  const [tkKey, session] = [s.tkKey ?? 'multi:A-B', s.session ?? s0Def]
  const [turnKeys, loadedMessageIds] = [s.turnKeys ?? noTurns(s.rows.length), idsOf(s.rows)]
  const nullRef = useRef<HTMLDivElement | null>(null)
  const mIn = { ...mDef, scrollRef: s.scrollRef ?? nullRef, transcriptKey: tkKey, turnKeys }
  const { turnDisclosure } = useNativeChatTurnFoldMotion({ ...mIn, turnStatuses: done(s.st ?? {}) })
  const pc0 = { transcriptKey: tkKey, session, loadedMessageIds, turnKeys, structureRows: s.rows }
  const pc = P.useNativeChatPaintedSuffixCut({ ...pc0, ...turnDisclosure })
  const f0 = { transcriptKey: tkKey, cutTurnKey: s.cut, turnKeys, hasOlder: s.older ?? true }
  const f1 = { ...f0, expandedTurnKeys: pc.expandedTurnKeys }
  const k = C.useNativeChatFoldedCutTurn(f1, s.rows[0]?.journalPosition?.sequence).foldedCutTurnKey
  const b0 = { turnKeys, partialTurnKey: s.p, cutTurnKey: k, paintedCut: pc.paintedCut }
  const st = s.st ? { turnStatuses: done(s.st) } : {}
  const built = build(s.rows, { ...b0, expandedTurnKeys: pc.expandedTurnKeys, ...st })
  const c1 = { hasDrawnSlots: built.slots.length > 0, readCurrent: s.session?.readCurrent ?? true }
  const cArgs = commitOf(s.rows, { ...c1, turnKeys, partialTurnKey: s.p, foldedCutTurnKey: k })
  P.useNativeChatCommitPaintedSuffix(pc.paintedSuffix, pc.visitKey, loadedMessageIds, cArgs)
  return { ...pc, ...built, foldedCutTurnKey: k }
}
const mountLiveCut = async (tail: JItem[], seq: number, initSeq?: number) => {
  const cfg = { emit: noop, observeActivity: noop, canTrim: () => true }
  const store = createStructuredAgentSessionReadSnapshotStore(cfg)
  store.apply({ type: 'history-page', page: pageOf(tail, 'tail', seq) })
  let onEv: (e: SubEv) => void = noop
  let [onClose, retry, opens] = [noop, noop, 0]
  const sub = async (_r: unknown, ev: (e: SubEv) => void, _e: unknown, cl: () => void) => {
    ;[opens, onEv, onClose] = [opens + 1, ev, cl]
    return { unsubscribe: noop }
  }
  const live = startStructuredAgentSessionLiveRead({
    sessionId: 's1',
    applyEvent: (event, opts) => store.apply({ type: 'event', event, ...opts }),
    applyError: noop,
    getCursor: () => store.getWorkingSnapshot().state.cursor,
    onContactLost: () => store.markStale(true),
    onHistoryReadInvalidated: store.invalidateOlderPages,
    readCurrentRequests: () => new Promise(() => {}),
    subscribeRetryNow: (fn) => ((retry = fn), noop),
    subscribe: sub
  })
  const prop = (gen?: number): HookStep => {
    const s = store.getSnapshot()
    const rows = s.state.items.map((x) => upd(x.itemId, x.sequence))
    const gen1 = gen ?? s.state.transcriptGeneration ?? 0
    const s0 = { olderHistoryGeneration: s.olderHistoryGeneration, transcriptGeneration: gen1 }
    return { tkKey: 'bot:s1::e1:0', rows, session: { ...s0, readCurrent: s.current } }
  }
  const tick = () => Promise.resolve()
  await tick()
  if (initSeq !== undefined) {
    onEv(batchEv(initSeq))
  }
  const { result, rerender } = renderHook(usePaintedHook, { initialProps: prop() })
  const sync = (gen?: number) => (act(() => rerender(prop(gen))), result.current)
  const prep = (at: number, items: JItem[], s: number) =>
    store.apply({ type: 'older-page', requestedCursor: cur(at), page: pageOf(items, 'before', s) })
  const reconnect = async (s: number) => (onClose(), retry(), await tick(), onEv(batchEv(s)))
  const [send, dispose] = [(e: SubEv) => onEv(e), () => (live.dispose(), cleanup())]
  return { store, result, sync, prep, send, reconnect, opens: () => opens, dispose }
}

describe('bot chat fold stability across painted cuts', () => {
  afterEach(cleanup)
  it('keeps every painted prepended fold stable in count and vertical anchor across 3 prepends and catch-up', () => {
    const paint = painter('bot-home:id:0')
    const snap = (slots: readonly Slot[], id: string) => {
      const slot = msgSlots(slots).find((s) => s.message.id === id)!
      const u = slot.updates!
      const prev = slots[slots.indexOf(slot) - 1]
      const args = { slot, previous: prev, timedRowsAfter: undefined, markerKey: undefined }
      const head = [nativeChatBotFoldCount(u), nativeChatBotFoldKey(u), slot.botUpdateKey]
      const tail = [u.map((m) => m.id), slot.followsActivity, slot.estimatedHeight]
      return [...head, ...tail, nativeChatSlotJoinsActivityAbove(args)]
    }
    const r0 = [plain('read-catalog', 125), ...seqUpd('row-127', 127, 9)]
    const r1 = [...seqUpd('row-86', 86, 39), ...r0]
    const fails = mk(6, (i) => failRow(`scheduled-${i + 1}`, 67 + i, `r-${i + 1}`))
    const r2 = [...seqUpd('row-44', 44, 23), ...fails, ...seqUpd('row-73', 73, 13), ...r1]
    const r3 = [plain('row-37', 37), ...seqUpd('row-38', 38, 6), ...r2]
    const [s0, s1, s2, s3, s4] = [r0, r1, r2, r3, [...r3, ...seqUpd('row-138', 138, 4)]].map(paint)
    const [s127, s86, s44] = [snap(s0, 'row-127-1'), snap(s1, 'row-86-1'), snap(s2, 'row-44-1')]
    const [s73, s138, exp3] = [snap(s2, 'row-73-1'), snap(s4, 'row-138-1'), [s44, s86, s127]]
    const trio = (s: readonly Slot[]) =>
      ['row-44-1', 'row-86-1', 'row-127-1'].map((k) => snap(s, k))
    eq([foldCounts(s0), s127[4], s127[6]], [[9], undefined, false])
    eq([foldCounts(s1), s86[4], s86[6], snap(s1, 'row-127-1')], [[39, 9], undefined, false, s127])
    const got2 = [foldCounts(s2), s44[4], s44[6], s73[4], s73[6]]
    eq(got2, [[23, 13, 39, 9], undefined, false, true, true])
    eq([snap(s2, 'row-86-1'), snap(s2, 'row-127-1')], [s86, s127])
    eq([foldCounts(s3), trio(s3)], [[6, 23, 13, 39, 9], exp3])
    eq([foldCounts(s4), s138[4], s138[6], trio(s4)], [[6, 23, 13, 39, 9, 4], true, true, exp3])
  })

  it('keeps a link command in the fold, gives a late start its item, and never draws an automatic link alone', () => {
    const item = { uid: 'i1', number: 1, title: 'Sign', status: 'working' as const }
    const link = (id: string, seq: number, ...d: string[]) => {
      const entries = [{ ...item, event: 'linked' as const, refs: d.map((x) => `dispatch:${x}`) }]
      const botItemNote = { noteId: id, by: 'bot' as const, entries }
      return msg(id, seq, { role: 'system', botItemNote })
    }
    const auto = [
      link('auto', 1, 'd0', 'd1'),
      upd('u-1', 2),
      upd('late', 3, 'd1'),
      link('more', 4, 'd9')
    ]
    const rows = [...auto, upd('u-2', 5), upd('near', 6, 'd2'), link('link-w7', 7, 'd2')]
    const slots = msgSlots(build([...rows, upd('u-3', 8)]).slots).filter((s) => s.drawsMessage)
    eq(slots.length, 1)
    const fold = slots[0]!.updates!.map((m) => [m.id, m.agentStartItems?.[0]?.title])
    eq(fold, [
      ['u-1', undefined],
      ['late', 'Sign'],
      ['u-2', undefined],
      ['near', undefined],
      ['link-w7', undefined],
      ['u-3', undefined]
    ])
  })

  it('splits same-dispatch event merging across multiple prepend cuts and the opening tail cut', () => {
    const ids = ['d-old2', 'd-old1', 'd-painted-1', 'd-painted-2', 'd-catchup']
    const rows = ids.map((id, i) => upd(id, 99 + i, 'dispatch-1'))
    const cut = { frozenFoldBoundaries: bounds([100, 101]), openingTailSeq: 102 }
    const slots = msgSlots(build(rows, { paintedCut: { ...cut, openingTailIndex: 0 } }).slots)
    const fmt = (s: (typeof slots)[number]) =>
      `${s.message.id}:${s.message.mergedEvents?.map((e) => e.id).join(',') ?? ''}`
    eq(slots.map(fmt), ['d-old2:', 'd-old1:', 'd-painted-2:d-painted-1', 'd-catchup:'])
  })

  it('flushes fading runs across the painted cut so a settling quiet turn never merges prepended and painted updates', () => {
    const rows = [upd('old-u', 100), toolRow('fading-tool', 100), ...seqUpd('p', 101, 2)]
    const o = { turnKeys: [undefined, 'f', undefined, undefined], turnStatuses: done({ f: 1 }) }
    const paintedCut = { frozenFoldBoundaries: bounds([101]) }
    const { slots } = build(rows, { ...o, leavingTurns: new Map([['f', null]]), paintedCut })
    const f = foldSlots(slots)
    const oldL = msgSlots(slots).find((s) => s.message.id === 'old-u')?.leaving
    eq([oldL, f.length, f[0]!.updates!.map((m) => m.id)], [undefined, 1, ['p-1', 'p-2']])
  })

  it('keeps painted partial-turn tool visible across tA -> A reanchor on prepend and keeps failures distinct', () => {
    const tool = toolRow('tool-1', 101)
    const t0 = { kind: 'turn' as const, turnId: 'tA', state: 'completed' as const, userItemId: 'A' }
    const turnBody = { ...t0, startedAt: 1000, completedAt: 3000, outcome: ok }
    const latestTurn = { itemId: 'tA', observedAt: 2, turn: turnBody }
    const member = (rows: readonly Msg[], items: JItem[]) =>
      nativeChatTurnMembership(rows, { items, submissions: [], latestTurn })
    const toolItem = jItem('tool-1', 101, { kind: 'tool-call', ...toolCall }, 'tA')
    const init = member([tool], [toolItem])
    const initQ = build([tool], { ...init, turnStatuses: done({ tA: 2 }) }).quietTurnKeys
    const cut = I.createPaintedSuffixCut()
    cut.commit('chat:id:0', undefined, commitOf([tool], init))
    const fails = mk(6, (i) => failRow(`fail-${i + 1}`, 90 + i, `r${i}`))
    const afterRows = [autoOpener(1, 'a'), ...fails, tool]
    const uItem = jItem('A', 1, { kind: 'message', role: 'user', blocks: txt('Run') })
    const after = member(afterRows, [uItem, jItem('tA', 2, turnBody), toolItem])
    const buildAfter = (o?: object) => buildA(afterRows, after.turnKeys, o)
    const paintedCut = cut.read('chat:id:0', idsOf(afterRows))
    const res = buildAfter({ paintedCut })
    const exp = buildAfter({ paintedCut, expandedTurnKeys: sOf('tA') })
    const slotA = msgSlots(res.slots).find((s) => s.message.id === 'A')
    eq([init.turnKeys, init.partialTurnKey, initQ.has('tA')], [['tA'], 'tA', false])
    eq([after.turnKeys[0], after.turnKeys.at(-1), after.partialTurnKey], ['A', 'A', undefined])
    eq([buildAfter().quietTurnKeys.has('A'), res.quietTurnKeys.has('A')], [true, false])
    eq([slotA?.status, slotA?.turnFolds, res.foldedTurnOf('tool-1')], [worked(2), true, 'A'])
    const idsA = msgSlots(res.slots).map((s) => s.message.id)
    eq(idsA, ['A', ...fails.map((f) => f.id)])
    eq([exp.foldedTurnOf('tool-1'), drawsId(exp.slots, 'tool-1')], [undefined, true])
    const cutFolded = I.createPaintedSuffixCut()
    cutFolded.commit('chat:id:1', undefined, commitOf([tool], { ...init, foldedCutTurnKey: 'tA' }))
    const before = cutFolded.read('chat:id:1')?.paintedPartials
    cutFolded.commit('chat:id:1', undefined, commitOf([tool], init))
    const afterP = cutFolded.read('chat:id:1')?.paintedPartials
    eq([before, afterP], [undefined, new Map([['tool-1', 'tA']])])
  })

  it('reconciles tA -> A and tB -> B disclosure aliases in one click and keeps another cut turn folded', () => {
    const r0 = [plain('c-row', 1), autoOpener(2, 'rB', 'B'), toolRow('tool-2', 3)]
    const messages = [...r0, autoOpener(4, 'rA', 'A'), toolRow('tool-1', 5)]
    const [turnKeys, turnStatuses] = [['C', 'B', 'B', 'A', 'A'], done({ A: 2, B: 3 })]
    const pAB = { 'tool-1': 'tA', 'tool-2': 'tB' }
    const cut = I.nativeChatResolvePaintedCut(messages, turnKeys, partCut([5], undefined, pAB))
    const re = (s: ReadonlySet<string>) => I.nativeChatReanchoredExpanded(s, cut)
    const eff = (s: ReadonlySet<string>) => K.reconcileNativeChatExpandedKeys(s, re(s))
    const click = (s: ReadonlySet<string>, k: string) => K.toggleNativeChatExpandedKey(s, k, re(s))
    const draws = (s: ReadonlySet<string>, id = 'tool-1') => {
      const o = { turnKeys, turnStatuses, paintedCut: cut, expandedTurnKeys: eff(s) }
      return drawsId(build(messages, o).slots, id)
    }
    const [both, onlyTA] = [sOf('A', 'tA'), sOf('tA')]
    const [afterOne, closedTA] = [click(both, 'A'), click(onlyTA, 'A')]
    const afterB = click(sOf('other', 'A', 'tA', 'B', 'tB'), 'B')
    const mayFold = (s: ReadonlySet<string>) => C.nativeChatCutTurnMayFold('C', turnKeys, eff(s))
    eq([[...eff(both)], draws(both), [...afterOne], draws(afterOne)], [['A'], true, [], false])
    const gM = [[...afterB], [...click(afterB, 'A')], draws(afterB, 'tool-2')]
    eq(gM, [['other', 'A'], ['other'], false])
    const gS = [draws(noSet), [...click(noSet, 'A')], draws(onlyTA), [...closedTA]]
    eq(gS, [false, ['A'], true, []])
    eq([draws(closedTA), [...click(closedTA, 'A')]], [false, ['A']])
    eq([mayFold(onlyTA), mayFold(sOf('tA', 'tB')), mayFold(sOf('D', 'tA'))], [true, true, false])
  })

  it('preserves oldest-eviction order and earliest dedup when reconciling expanded keys', () => {
    const alias = [{ from: 'tA', to: 'A' }]
    const rec = (s: ReadonlySet<string>) => [...K.reconcileNativeChatExpandedKeys(s, alias)]
    eq(rec(sOf('tA', 'x', 'y')), ['A', 'x', 'y'])
    eq(rec(sOf('tA', 'x', 'A')), ['A', 'x'])
    eq(rec(sOf('A', 'x', 'tA')), ['A', 'x'])
    const full = new Set(['tA', ...mk(127, (i) => `k${i}`)])
    const next = K.toggleNativeChatExpandedKey(full, 'k127', alias)
    eq([next.size, next.has('A'), next.has('k0'), next.has('k127')], [128, false, true, true])
  })

  it('classifies mixed/reordered sequences identically to binary search and preserves alias + seam behavior', () => {
    const seqs = mk(150, (i) => (i + 1) * 10)
    const cut = { frozenFoldBoundaries: bounds(seqs), openingTailSeq: 1520, openingTailIndex: 2 }
    const cutC = I.createNativeChatCutZoneCursor(cut)!
    const preC = I.createNativeChatPrependZoneCursor(cut)!
    const probes = [5, 10, 750, 1500, 1520, 1520, 1600, 45, 49, 50, 1495, 15, 1510, 0]
    for (const [at, sequence] of probes.entries()) {
      const index = at === 5 ? 3 : at === 4 ? 2 : 0
      const exp = seqs.filter((b) => b <= sequence).length
      const past = sequence > 1520 || (sequence === 1520 && index > 2)
      eq([preC({ sequence, index }), cutC({ sequence, index })], [exp, past ? -1 : exp])
    }
    const u4 = [105, 106, 55, 107].map((q, i) => upd(`m${i + 1}`, q, 'd1'))
    const mixed = [...u4, autoOpener(120, 'r'), toolRow('tool-1', 121)]
    const turnKeys = [...noTurns(4), 'A', 'A']
    const mixedCut = I.nativeChatResolvePaintedCut(mixed, turnKeys, partCut([50, 100], 120))
    const built = buildA(mixed, turnKeys, { paintedCut: mixedCut, expandedTurnKeys: sOf('tA') })
    const fmt = (s: ReturnType<typeof msgSlots>[number]) =>
      `${s.message.id}:${s.message.mergedEvents?.map((e) => e.id).join(',') ?? ''}:${s.followsActivity ?? ''}`
    eq(msgSlots(built.slots).map(fmt), ['m2:m1:', 'm3::', 'm4::', 'A::true', 'tool-1::'])
  })

  it('preserves painted folds across transport reconnects and resets on replacement or trim', async () => {
    const [tail9, old39] = [seqJ('p', 101, 9), seqJ('old', 62, 39)]
    const h = await mountLiveCut(tail9, 109, 109)
    try {
      const [s, f] = [h.result.current.slots, foldSlots(h.result.current.slots)]
      const [c1, key9] = [foldCounts(s), f[0]!.botUpdateKey]
      h.prep(101, old39, 109)
      const [c2, gen0] = [foldCounts(h.sync().slots), h.store.getSnapshot().olderHistoryGeneration]
      await h.reconnect(109)
      const after = foldSlots(h.sync().slots)
      const bumped = h.store.getSnapshot().olderHistoryGeneration > gen0
      eq([c1, c2, h.opens(), bumped], [[9], [39, 9], 2, true])
      eq([foldCounts(after), after[1]!.botUpdateKey], [[39, 9], key9])
      h.store.trimUnusedHistory(100)
      const kept = foldCounts(h.sync().slots)
      h.store.trimUnusedHistory(9)
      const trimmed = [kept, h.sync().paintedCut, h.sync().paintedCut?.frozenFoldBoundaries]
      eq(trimmed, [[39, 9], undefined, { seq: 101, next: null }])
      h.prep(101, old39, 109)
      const rePrep = foldCounts(h.sync().slots)
      const snapPage = pageOf([...tail9, ...seqJ('n', 110, 4)], 'tail', 113)
      h.send({ type: 'snapshot', sessionId: 's1', fence: 1, page: snapPage })
      const end = [rePrep, foldCounts(h.sync().slots), h.sync().paintedCut?.frozenFoldBoundaries]
      eq([...end, h.sync(-1).paintedCut], [[39, 9], [13], { seq: 101, next: null }, undefined])
    } finally {
      h.dispose()
    }
  })

  it('preserves surviving boundaries and prepend protection after live-batch retention trims', async () => {
    const h = await mountLiveCut(seqJ('p', 1, 300), 300)
    try {
      const gen0 = h.store.getSnapshot().state.transcriptGeneration
      const initC = foldCounts(h.result.current.slots)
      h.send(batchEv(1153, seqJ('p', 301, 853)))
      const st = h.store.getSnapshot().state
      const a1 = [initC, st.items[0]?.sequence, st.transcriptGeneration, foldCounts(h.sync().slots)]
      eq(a1, [[300], 130, gen0, [171, 853]])
      h.prep(130, seqJ('p', 1, 129), 1153)
      const p1 = foldCounts(h.sync().slots)
      h.store.apply({ type: 'event', event: batchEv(1582, seqJ('p', 1154, 429)) })
      const a2 = [p1, h.store.getSnapshot().state.items[0]?.sequence, foldCounts(h.sync().slots)]
      h.prep(430, seqJ('p', 301, 129), 1582)
      eq([...a2, foldCounts(h.sync().slots)], [[129, 171, 853], 430, [1153], [129, 1153]])
      const [paint, r1, r201] = [painter('v'), seqUpd('p', 1, 200), seqUpd('p', 201, 100)]
      const pCounts = (r: readonly Msg[]) => foldCounts(paint(r))
      eq([pCounts(r201), pCounts([...r1, ...r201])], [[100], [200, 100]])
      eq(pCounts([...r1.slice(129), ...r201]), [71, 100])
      eq(pCounts([...r1, ...r201]), [129, 71, 100])
      const tCut = I.createPaintedSuffixCut()
      const [tRow, sRow] = [toolRow('tool-1', 101), plain('p-130', 130)]
      const tArgs = commitOf([tRow, sRow], { turnKeys: ['tA', undefined], partialTurnKey: 'tA' })
      tCut.commit('p', sOf('tool-1', 'p-130'), tArgs)
      tCut.commit('p', sOf('p-130'), commitOf([sRow]))
      eq(tCut.read('p', sOf('p-130'))?.paintedPartials, undefined)
    } finally {
      h.dispose()
    }
  })

  it('tracks multiple painted partial turns (A then B) for quiet-turn protection, disclosure reconciliation, and eviction pruning', () => {
    const [tC, oB, b1] = [toolRow('tool-C', 40), autoOpener(50, 'rB', 'B'), toolRow('tool-B1', 51)]
    const [b2, oA, tA] = [toolRow('tool-B2', 52), autoOpener(80, 'rA', 'A'), toolRow('tool-A', 101)]
    const init: HookStep = { rows: [tA], turnKeys: ['tA'], st: { tA: 2 }, p: 'tA' }
    const { result, rerender } = renderHook(usePaintedHook, { initialProps: init })
    const go = (o: HookStep) => (act(() => rerender(o)), result.current)
    const tog = (k: string) => (act(() => result.current.onToggleExpandedTurn(k)), result.current)
    const parts = (cut = result.current.paintedSuffix.read(result.current.visitKey)) =>
      [...(cut?.paintedPartials?.entries() ?? [])].map(([k, v]) => `${k}:${v}`)
    const [c1, pB] = [result.current, { st: { tB: 3, A: 2 }, p: 'tB', cut: 'tB' }]
    const g1 = [c1.quietTurnKeys.has('tA'), c1.foldedTurnOf('tool-A')]
    eq([...g1, drawsId(tog('tA').slots, 'tool-A')], [false, 'tA', true])
    const s2 = go({ rows: [b2, oA, tA], turnKeys: ['tB', 'A', 'A'], ...pB })
    const g2 = [s2.foldedCutTurnKey, s2.quietTurnKeys.has('A'), [...s2.expandedTurnKeys]]
    eq([...g2, drawsId(s2.slots, 'tool-A'), parts()], ['tB', false, ['A'], true, ['tool-A:tA']])
    const s3 = go({ rows: [b1, b2, oA, tA], turnKeys: ['tB', 'tB', 'A', 'A'], ...pB })
    const g3 = [s3.foldedCutTurnKey, s3.quietTurnKeys.has('tB'), s3.foldedTurnOf('tool-B1')]
    eq([...g3, parts()], [undefined, false, 'tB', ['tool-A:tA', 'tool-B1:tB']])
    eq([drawsId(tog('tB').slots, 'tool-B1'), parts().length], [true, 2])
    const r4 = [tC, oB, b1, b2, oA, tA]
    const tk4 = ['tC', 'B', 'B', 'B', 'A', 'A']
    const s4 = go({ rows: r4, turnKeys: tk4, st: { tC: 4, B: 3, A: 2 }, p: 'tC', cut: 'tC' })
    const g4 = [s4.foldedCutTurnKey, s4.quietTurnKeys.has('A'), s4.quietTurnKeys.has('B')]
    eq([...g4, [...s4.expandedTurnKeys]], ['tC', false, false, ['A', 'B']])
    eq([drawsId(s4.slots, 'tool-B1'), drawsId(s4.slots, 'tool-A')], [true, true])
    const c4 = tog('B')
    const f4 = [drawsId(c4.slots, 'tool-B1'), c4.foldedTurnOf('tool-B1')]
    eq([[...c4.expandedTurnKeys], ...f4, drawsId(c4.slots, 'tool-A')], [['A'], false, 'B', true])
    const [r5, tk3, o5] = [[oB, b1, b2], ['B', 'B', 'B'], { st: { B: 3 }, older: false }]
    const s5 = go({ rows: r5, turnKeys: tk3, ...o5 })
    const p5 = [s5.quietTurnKeys.has('B'), parts()]
    const s6 = go({ rows: [...r5, plain('tail', 110)], turnKeys: [...tk3, undefined], ...o5 })
    go({ rows: [plain('p', 200)], turnKeys: [undefined], st: {}, older: false })
    const p6 = [...p5, s6.quietTurnKeys.has('B'), parts(s6.paintedCut), parts()]
    eq(p6, [false, ['tool-B1:tB'], false, ['tool-B1:tB'], []])
  })

  it('captures greatest loaded journal position for opening tail when draw order moves a queued opener last', () => {
    const u = (id: string, seq: number) => msg(id, seq, { role: 'user', blocks: txt(id) })
    const u3 = [upd('u1', 11), upd('u2', 13), upd('u3', 14)]
    const rows = [u('A', 10), ...u3, toolRow('tA', 15), u('B', 12)]
    const [turnKeys, ids] = [['A', undefined, undefined, undefined, 'A', 'B'], idsOf(rows)]
    eq(foldCounts(build(rows, { turnKeys }).slots), [3])
    for (const extra of [{}, { openingTail: { sequence: 15, sequenceIndex: 0 } }]) {
      const cut = I.createPaintedSuffixCut()
      cut.commit('k', ids, commitOf(rows, { readCurrent: false, turnKeys, ...extra }))
      const pCut = cut.read('k', ids)
      const fc = foldCounts(build(rows, { turnKeys, paintedCut: pCut }).slots)
      const z = I.createNativeChatCutZoneCursor(pCut)!({ sequence: 16, index: 0 })
      eq([pCut?.openingTailSeq, fc, z], [15, [3], -1])
    }
  })

  it('reads latest expanded aliases inside a deferred view-transition toggle after tA -> A commits', () => {
    const vp = document.createElement('div')
    vp.setAttribute('data-native-chat-scroll', '')
    let pending: (() => void) | undefined
    const vt = { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition: noop }
    const startViewTransition = ({ update }: { update: () => void }) => ((pending = update), vt)
    document.body.append(Object.assign(vp, { startViewTransition }))
    const [base, tool] = [{ tkKey: 'deferred:tA', scrollRef: { current: vp } }, toolRow('t1', 101)]
    const init: HookStep = { ...base, rows: [tool], turnKeys: ['tA'], st: { tA: 2 }, p: 'tA' }
    try {
      const { result, rerender } = renderHook(usePaintedHook, { initialProps: init })
      const run = (fn: () => void) => (act(fn), [...result.current.expandedTurnKeys])
      const opened = (act(() => result.current.onToggleExpandedTurn('tA')), run(() => pending!()))
      pending = undefined
      act(() => result.current.onToggleExpandedTurn('tA'))
      const rows = [autoOpener(1, 'rA', 'A'), tool]
      const before = run(() => rerender({ ...base, rows, turnKeys: ['A', 'A'], st: { A: 2 } }))
      eq([opened, typeof pending, before, run(() => pending!())], [['tA'], 'function', ['A'], []])
    } finally {
      vp.remove()
    }
  })
})

describe('latest response', () => {
  const [ask, reply] = [msg('A', 1, { role: 'user', blocks: txt('Hi') }), plain('a1', 2)]
  const next = msg('B', 3, { role: 'user', blocks: txt('Next') })
  const latest = (rows: readonly Msg[], o: object) =>
    msgSlots(build(rows, { botChat: false, botAnswers: false, ...o }).slots)
      .filter((s) => s.latestResponse)
      .map((s) => s.message.id)

  it('marks no earlier reply while a new turn works, then the newest once it settles', () => {
    const active = { startedAt: 3000, thinking: true }
    const turnKeys = ['A', 'A', 'B']
    const live = { turnKeys, liveTurnKey: 'B', turnStatuses: { ...done({ A: 2 }), active } }
    const settled = { turnKeys, liveTurnKey: 'B', turnStatuses: done({ A: 2, B: 2 }) }
    eq(latest([ask, reply, next], { ...live, isWorking: true }), [])
    eq(latest([ask, reply, next], { ...live, lifecycleWorking: true }), [])
    eq(latest([ask, reply, next], settled), ['a1'])
    const answered = [ask, reply, next, plain('b1', 4)]
    eq(latest(answered, { ...settled, turnKeys: [...turnKeys, 'B'] }), ['b1'])
  })
})
