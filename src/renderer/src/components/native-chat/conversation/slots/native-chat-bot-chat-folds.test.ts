// @vitest-environment happy-dom
// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, merged failures, reconnect resets, and redundant scans.
import { act, cleanup, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage as Msg } from '#shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem as JItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent as SubEv } from '#shared/agent-session/agent-session-wire'
import { startStructuredAgentSessionLiveRead } from '#shared/agent-session/view/live-read/structured-agent-session-live-read'
import { nativeChatTurnMembership } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { createStructuredAgentSessionReadSnapshotStore } from '@/runtime/native-chat/session-read/structured-agent-session-read-snapshot-store'
import {
  buildNativeChatTranscript,
  type NativeChatMessageSlot as MsgSlot,
  type NativeChatTranscriptSlot as Slot
} from './native-chat-transcript-slots'
import { nativeChatBotFoldCount, nativeChatBotFoldKey } from './native-chat-bot-chat-folds'
import { nativeChatSlotJoinsActivityAbove } from './native-chat-activity-row-joins'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import {
  createNativeChatCutZoneCursor,
  createNativeChatPrependZoneCursor,
  createPaintedSuffixCut,
  nativeChatReanchoredExpanded,
  nativeChatResolvePaintedCut,
  type NativeChatFoldBoundary as Bound,
  type NativeChatTranscriptSlotsInput as Input
} from './native-chat-transcript-input'
import {
  useNativeChatCommitPaintedSuffix,
  useNativeChatPaintedSuffixCut
} from './use-native-chat-painted-suffix-cut'
import {
  reconcileNativeChatExpandedKeys,
  toggleNativeChatExpandedKey
} from '../../messages/disclosure/native-chat-expanded-keys'
import { useNativeChatExpandedTurns } from '../../messages/disclosure/use-native-chat-expanded-turns'
import {
  nativeChatCutTurnMayFold,
  useNativeChatFoldedCutTurn
} from './use-native-chat-folded-cut-turn'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'

type CommitArgs = Parameters<ReturnType<typeof createPaintedSuffixCut>['commit']>[2]
const eq = <T>(a: T, b: T) => expect(a).toEqual(b)
const mk = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i))
const [noop, noSet, ok] = [() => {}, new Set<string>(), 'success' as const]
const sOf = (...k: string[]) => new Set(k)
const idsOf = (r: readonly Msg[]) => new Set(r.map((m) => m.id))
const noTurns = (n: number) => mk(n, () => undefined)
const bounds = (s: readonly number[]): Bound | undefined =>
  s.reduceRight<Bound | null>((next, seq) => ({ seq, next }), null) ?? undefined
const a1 = { id: 'a1', name: 'N', enabled: true, nextRunAt: 0, updatedAt: 1, dtstart: 1, rrule: '' }
const autoRun = (runId: string) => {
  const r0 = { trigger: 'scheduled' as const, instructionsLength: 10 }
  return { runId, ...r0, automation: { ...a1, workspaceId: 'w' } }
}
const txt = (text: string) => [{ type: 'text' as const, text }]
const m0 = { role: 'assistant' as const, blocks: [], source: 'transcript' as const }
const msg = (id: string, sequence: number, f?: Partial<Msg>): Msg => {
  const journalPosition = { sequence, index: 0 }
  return { ...m0, id, timestamp: sequence * 1000, journalPosition, ...f }
}
const plain = (id: string, seq: number) => msg(id, seq, { state: 'completed', blocks: txt('R') })
const autoOpener = (seq: number, runId: string, id = 'A') =>
  msg(id, seq, { role: 'user', blocks: txt('Run'), automationRun: autoRun(runId) })
const fromA = { kind: 'agent' as const, senders: [], orchestration: null }
const u0 = { role: 'system' as const, agentStart: true as const, from: fromA }
const upd = (id: string, seq: number, d?: string) =>
  msg(id, seq, { ...u0, blocks: txt(`U ${id}`), ...(d ? { agentStartDispatchId: d } : {}) })
const seqUpd = (p: string, s: number, n: number) => mk(n, (i) => upd(`${p}-${i + 1}`, s + i))
const actsFor = [{ kind: 'owner' as const }]
const failRow = (id: string, seq: number, runId: string) => {
  const f1 = { run: autoRun(runId), actsFor, error: 'Busy', text: `F ${runId}`, at: seq * 1000 }
  return msg(id, seq, { role: 'user', blocks: txt(`F ${runId}`), automationRunNotStarted: f1 })
}
const toolCall = { name: 'Read', input: { path: 'a.ts' }, state: 'completed' as const }
const toolRow = (id: string, seq: number) =>
  msg(id, seq, { state: 'completed', blocks: [{ type: 'tool-call', callId: id, ...toolCall }] })
const jItem = (itemId: string, sequence: number, body?: JItem['body'], tid?: string): JItem => {
  const turnScope: JItem['turnScope'] = tid ? { kind: 'turn', turnItemId: tid } : { kind: 'thread' }
  const b = body ?? { kind: 'message' as const, role: 'assistant' as const, blocks: txt(itemId) }
  return { itemId, revision: 1, sequence, observedAt: sequence, turnScope, body: b }
}
const seqJ = (p: string, s: number, n: number) => mk(n, (i) => jItem(`${p}-${s + i}`, s + i))
const worked = (s: number) => ({ startedAt: 1000, thinking: false, workedSeconds: s, verdict: ok })
const done = (o: Record<string, number>) => {
  const completedByTurn = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, worked(v)]))
  return { active: null, completedByTurn }
}
const pDef: Record<string, string> = { 'tool-1': 'tA' }
const partCut = (s: readonly number[], tail?: number, p = pDef) => {
  const o = tail !== undefined ? { openingTailSeq: tail, openingTailIndex: 0 } : {}
  return { frozenFoldBoundaries: bounds(s), ...o, paintedPartials: new Map(Object.entries(p)) }
}
const c0 = { isVisible: true, readPhase: 'ready', hasDrawnSlots: true, hasJournal: true }
const commitOf = (structureRows: readonly Msg[], extra?: Partial<CommitArgs>): CommitArgs => {
  const base = { ...c0, readCurrent: true, structureRows, turnKeys: noTurns(structureRows.length) }
  return { ...base, ...extra }
}
const d1 = { liveTurnKey: undefined, receipts: new Map(), turnDiffs: new Map(), botChat: true }
const d2 = { expandedTurnKeys: noSet, isWorking: false, lifecycleWorking: false, botAnswers: true }
const d0 = { ...d1, ...d2, turnStatuses: done({}) }
const build = (messages: readonly Msg[], o?: Partial<Input>) =>
  buildNativeChatTranscript({ ...d0, messages, turnKeys: noTurns(messages.length), ...o })
const buildA = (m: readonly Msg[], turnKeys: readonly (string | undefined)[], o?: Partial<Input>) =>
  build(m, { turnKeys, turnStatuses: done({ A: 2 }), ...o })
const msgSlots = (s: readonly { kind: string }[]) =>
  s.filter((x): x is MsgSlot => x.kind === 'message')
const foldSlots = (s: readonly { kind: string }[]) => msgSlots(s).filter((x) => !!x.updates)
const foldCounts = (s: readonly { kind: string }[]) =>
  foldSlots(s).map((x) => nativeChatBotFoldCount(x.updates!))
const drawsId = (s: readonly { kind: string }[], id: string) =>
  msgSlots(s).some((x) => x.message.id === id && x.drawsMessage)
const cur = (sequence: number) => ({ epoch: 'e1', sequence })
const p0 = { sessionId: 's1', epoch: 'e1', removedItemIds: [], submissions: [], hasNewer: false }
const pageOf = (items: JItem[], direction: 'tail' | 'before', seq: number) => {
  const [lo, hi] = [cur(items[0]!.sequence), cur(items.at(-1)!.sequence)]
  const p1 = { ...p0, direction, liveCursor: cur(seq), items, hasOlder: direction === 'tail' }
  return { ...p1, window: { oldest: lo, newest: hi, nextCursor: lo } }
}
const batchEv = (seq: number, items: JItem[] = []): SubEv => {
  const batch = { cursor: cur(seq), items, removedItemIds: [], submissions: [] }
  return { type: 'batch', sessionId: 's1', batch }
}
const painter = (k: string) => {
  const cut = createPaintedSuffixCut()
  return (rows: readonly Msg[]) => {
    const ids = idsOf(rows)
    const { slots } = build(rows, { paintedCut: cut.read(k, ids) })
    cut.commit(k, ids, commitOf(rows, { readCurrent: false }))
    return slots
  }
}
type HookStep = {
  tkKey?: string
  rows: readonly Msg[]
  session?: { olderHistoryGeneration: number; transcriptGeneration: number; readCurrent?: boolean }
  turnKeys?: readonly (string | undefined)[]
  st?: Record<string, number>
  p?: string
  cut?: string
  older?: boolean
}
const s0Def = { olderHistoryGeneration: 0, transcriptGeneration: 0 }
const usePaintedHook = (s: HookStep) => {
  const [tkKey, session] = [s.tkKey ?? 'multi:A-B', s.session ?? s0Def]
  const turnKeys = s.turnKeys ?? noTurns(s.rows.length)
  const [exp, toggle, , reconcile] = useNativeChatExpandedTurns(tkKey)
  const loadedMessageIds = idsOf(s.rows)
  const pc0 = { transcriptKey: tkKey, session, loadedMessageIds, turnKeys }
  const pc1 = { structureRows: s.rows, expandedTurnKeys: exp, onToggleExpandedTurn: toggle }
  const pc = useNativeChatPaintedSuffixCut({ ...pc0, ...pc1, onReconcileExpandedTurn: reconcile })
  const f0 = { transcriptKey: tkKey, cutTurnKey: s.cut, turnKeys, hasOlder: s.older ?? true }
  const f1 = { ...f0, expandedTurnKeys: pc.expandedTurnKeys }
  const { foldedCutTurnKey } = useNativeChatFoldedCutTurn(f1, s.rows[0]?.journalPosition?.sequence)
  const b0 = { turnKeys, partialTurnKey: s.p, cutTurnKey: foldedCutTurnKey }
  const b1 = { paintedCut: pc.paintedCut, expandedTurnKeys: pc.expandedTurnKeys }
  const built = build(s.rows, { ...b0, ...b1, ...(s.st ? { turnStatuses: done(s.st) } : {}) })
  const c1 = { hasDrawnSlots: built.slots.length > 0, readCurrent: s.session?.readCurrent ?? true }
  const cArgs = commitOf(s.rows, { ...c1, turnKeys, partialTurnKey: s.p, foldedCutTurnKey })
  useNativeChatCommitPaintedSuffix(pc.paintedSuffix, pc.visitKey, loadedMessageIds, cArgs)
  return { ...pc, ...built, foldedCutTurnKey }
}
const mountLiveCut = async (tail: JItem[], seq: number, initSeq?: number) => {
  const cfg = { emit: noop, observeActivity: noop, canTrim: () => true }
  const store = createStructuredAgentSessionReadSnapshotStore(cfg)
  store.apply({ type: 'history-page', page: pageOf(tail, 'tail', seq) })
  let onEv: (e: SubEv) => void = noop
  let [onClose, retry, opens] = [noop, noop, 0]
  const live = startStructuredAgentSessionLiveRead({
    sessionId: 's1',
    applyEvent: (event, opts) => store.apply({ type: 'event', event, ...opts }),
    applyError: noop,
    getCursor: () => store.getWorkingSnapshot().state.cursor,
    onContactLost: () => store.markStale(true),
    onHistoryReadInvalidated: store.invalidateOlderPages,
    readCurrentRequests: () => new Promise(() => {}),
    subscribeRetryNow: (fn) => ((retry = fn), noop),
    subscribe: async (_r, ev, _e, cl) => (
      ([opens, onEv, onClose] = [opens + 1, ev, cl]),
      { unsubscribe: noop }
    )
  })
  const prop = (gen?: number): HookStep => {
    const s = store.getSnapshot()
    const rows = s.state.items.map((x) => upd(x.itemId, x.sequence))
    const transcriptGeneration = gen ?? s.state.transcriptGeneration ?? 0
    const s0 = { olderHistoryGeneration: s.olderHistoryGeneration, transcriptGeneration }
    return { tkKey: 'bot:s1::e1:0', rows, session: { ...s0, readCurrent: s.current } }
  }
  await Promise.resolve()
  if (initSeq !== undefined) {
    onEv(batchEv(initSeq))
  }
  const { result, rerender } = renderHook(usePaintedHook, { initialProps: prop() })
  const sync = (gen?: number) => (act(() => rerender(prop(gen))), result.current)
  const prep = (at: number, items: JItem[], s: number) =>
    store.apply({ type: 'older-page', requestedCursor: cur(at), page: pageOf(items, 'before', s) })
  const reconnect = async (s: number) => {
    onClose()
    retry()
    await Promise.resolve()
    onEv(batchEv(s))
  }
  const [send, dispose] = [(e: SubEv) => onEv(e), () => (live.dispose(), cleanup())]
  return { store, result, sync, prep, send, reconnect, opens: () => opens, dispose }
}

describe('bot chat fold stability across painted cuts', () => {
  it('keeps painted 9-update and 39-update folds intact across prepends and separates catch-up additions', () => {
    const [p9, p39] = [seqUpd('p', 101, 9), seqUpd('old1', 62, 39)]
    const cut1 = { frozenFoldBoundaries: bounds([101]), openingTailSeq: 109, openingTailIndex: 0 }
    const cut2 = { ...cut1, frozenFoldBoundaries: bounds([62, 101]) }
    const check = (rows: readonly Msg[], at: number, paintedCut?: typeof cut1) => {
      const f = foldSlots(build(rows, { paintedCut }).slots)
      const u = f[at]!.updates!
      return [foldCounts(f), nativeChatBotFoldKey(u), f[at]!.botUpdateKey, u.map((m) => m.id)]
    }
    const [c0, ...k0] = check(p9, 0)
    eq(c0, [9])
    eq(check([...p39, ...p9], 1, cut1), [[39, 9], ...k0])
    const all = [...seqUpd('old2', 49, 13), ...p39, ...p9, ...seqUpd('new', 110, 4)]
    eq(check(all, 2, cut2), [[13, 39, 9, 4], ...k0])
  })

  it('keeps every painted prepended fold stable in count and vertical anchor across 3 prepends and catch-up', () => {
    const paint = painter('bot-home:id:0')
    const snap = (slots: readonly Slot[], id: string) => {
      const i = slots.findIndex((s) => s.kind === 'message' && s.message.id === id)
      const slot = slots[i]
      if (slot?.kind !== 'message') {
        throw new Error(id)
      }
      const u = slot.updates!
      const args = { slot, previous: slots[i - 1], timedRowsAfter: undefined, markerKey: undefined }
      const head = [nativeChatBotFoldCount(u), nativeChatBotFoldKey(u), slot.botUpdateKey] as const
      const join = nativeChatSlotJoinsActivityAbove(args)
      const tail = [u.map((m) => m.id), slot.followsActivity, slot.estimatedHeight, join] as const
      return [...head, ...tail] as const
    }
    const rows0 = [plain('read-catalog', 125), ...seqUpd('row-127', 127, 9)]
    const s0 = paint(rows0)
    const s127 = snap(s0, 'row-127-1')
    eq([foldCounts(s0), s127[4], s127[6]], [[9], undefined, false])
    const rows1 = [...seqUpd('row-86', 86, 39), ...rows0]
    const s1 = paint(rows1)
    const s86 = snap(s1, 'row-86-1')
    eq([foldCounts(s1), s86[4], s86[6], snap(s1, 'row-127-1')], [[39, 9], undefined, false, s127])
    const fails = mk(6, (i) => failRow(`scheduled-${i + 1}`, 67 + i, `r-${i + 1}`))
    const rows2 = [...seqUpd('row-44', 44, 23), ...fails, ...seqUpd('row-73', 73, 13), ...rows1]
    const s2 = paint(rows2)
    const [s44, s73] = [snap(s2, 'row-44-1'), snap(s2, 'row-73-1')]
    const got2 = [foldCounts(s2), s44[4], s44[6], s73[4], s73[6]]
    eq(got2, [[23, 13, 39, 9], undefined, false, true, true])
    eq([snap(s2, 'row-86-1'), snap(s2, 'row-127-1')], [s86, s127])
    const rows3 = [plain('row-37', 37), ...seqUpd('row-38', 38, 6), ...rows2]
    const s3 = paint(rows3)
    const trio = (s: readonly Slot[]) =>
      ['row-44-1', 'row-86-1', 'row-127-1'].map((id) => snap(s, id))
    const exp3 = [s44, s86, s127]
    eq([foldCounts(s3), trio(s3)], [[6, 23, 13, 39, 9], exp3])
    const s4 = paint([...rows3, ...seqUpd('row-138', 138, 4)])
    const s138 = snap(s4, 'row-138-1')
    eq([foldCounts(s4), s138[4], s138[6], trio(s4)], [[6, 23, 13, 39, 9, 4], true, true, exp3])
  })

  it('splits same-dispatch event merging across multiple prepend cuts and the opening tail cut', () => {
    const ids = ['d-old2', 'd-old1', 'd-painted-1', 'd-painted-2', 'd-catchup']
    const rows = ids.map((id, i) => upd(id, 99 + i, 'dispatch-1'))
    const cut = { frozenFoldBoundaries: bounds([100, 101]), openingTailSeq: 102 }
    const got = msgSlots(build(rows, { paintedCut: { ...cut, openingTailIndex: 0 } }).slots).map(
      (s) => `${s.message.id}:${s.message.mergedEvents?.map((e) => e.id).join(',') ?? ''}`
    )
    eq(got, ['d-old2:', 'd-old1:', 'd-painted-2:d-painted-1', 'd-catchup:'])
  })

  it('flushes fading runs across the painted cut so a settling quiet turn never merges prepended and painted updates', () => {
    const rows = [upd('old-u', 100), toolRow('fading-tool', 100), ...seqUpd('p', 101, 2)]
    const { slots } = build(rows, {
      turnKeys: [undefined, 'fading-turn', undefined, undefined],
      turnStatuses: done({ 'fading-turn': 1 }),
      leavingTurns: new Map([['fading-turn', null]]),
      paintedCut: { frozenFoldBoundaries: bounds([101]) }
    })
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
    eq([init.turnKeys, init.partialTurnKey, initQ.has('tA')], [['tA'], 'tA', false])
    const cut = createPaintedSuffixCut()
    cut.commit('chat:id:0', undefined, commitOf([tool], init))
    const fails = mk(6, (i) => failRow(`fail-${i + 1}`, 90 + i, `r${i}`))
    const afterRows = [autoOpener(1, 'a'), ...fails, tool]
    const userItem = jItem('A', 1, { kind: 'message', role: 'user', blocks: txt('Run') })
    const after = member(afterRows, [userItem, jItem('tA', 2, turnBody), toolItem])
    eq([after.turnKeys[0], after.turnKeys.at(-1), after.partialTurnKey], ['A', 'A', undefined])
    const buildAfter = (o?: Partial<Input>) => buildA(afterRows, after.turnKeys, o)
    eq(buildAfter().quietTurnKeys.has('A'), true)
    const paintedCut = cut.read('chat:id:0', idsOf(afterRows))
    const res = buildAfter({ paintedCut })
    const slotA = msgSlots(res.slots).find((s) => s.message.id === 'A')
    const gotA = [res.quietTurnKeys.has('A'), slotA?.status, slotA?.turnFolds]
    eq([...gotA, res.foldedTurnOf('tool-1')], [false, worked(2), true, 'A'])
    const idsA = msgSlots(res.slots).map((s) => s.message.id)
    eq(idsA, ['A', ...fails.map((f) => f.id)])
    const exp = buildAfter({ paintedCut, expandedTurnKeys: sOf('tA') })
    eq([exp.foldedTurnOf('tool-1'), drawsId(exp.slots, 'tool-1')], [undefined, true])
    const cutFolded = createPaintedSuffixCut()
    cutFolded.commit('chat:id:1', undefined, commitOf([tool], { ...init, foldedCutTurnKey: 'tA' }))
    eq(cutFolded.read('chat:id:1')?.paintedPartials, undefined)
    cutFolded.commit('chat:id:1', undefined, commitOf([tool], init))
    eq(cutFolded.read('chat:id:1')?.paintedPartials, new Map([['tool-1', 'tA']]))
  })

  it('does zero structural rebuilds per streamed token across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      const updates = seqUpd('u', 1, count - 1)
      const reply = msg('live-reply', count, { state: 'running', blocks: txt('Hi') })
      const saved = [...updates, reply]
      const cut = { frozenFoldBoundaries: bounds([100, 250]), openingTailSeq: count }
      const paintedCut = { ...cut, openingTailIndex: 0 }
      const input: Input = { ...d0, messages: saved, turnKeys: noTurns(saved.length), paintedCut }
      const streamed = createNativeChatStreamedTranscript()
      const init = streamed(input, saved, saved)
      let [rebuilds, prev] = [0, saved]
      for (let t = 1; t <= 50; t += 1) {
        const next = [...updates, { ...reply, blocks: txt(`Hi ${'tok '.repeat(t)}`) }]
        noteRevisedInPlace(next, prev, [saved.length - 1])
        const patched = streamed(input, saved, next)
        rebuilds += Number(patched.foldedTurnOf !== init.foldedTurnOf)
        expect(patched.slots[0]).toBe(init.slots[0])
        prev = next
      }
      eq(rebuilds, 0)
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats and terminal commits across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const trackPos = (r: Msg, pos: Msg['journalPosition']) => {
        const d = { enumerable: true, get: () => ((visits += 1), pos) }
        return Object.defineProperty(r, 'journalPosition', d)
      }
      const rows = mk(count, (i) => trackPos(plain(`p-${i}`, i + 1), { sequence: i + 1, index: 0 }))
      const cut = { frozenFoldBoundaries: bounds([1, 50, 100]) }
      build(rows, { botChat: false, botAnswers: false, paintedCut: cut })
      eq(visits, 0)
      const loaded = idsOf(rows)
      type CutObj = ReturnType<typeof createPaintedSuffixCut>
      const run = (c: CutObj, k: string, ids: ReadonlySet<string>, o: CommitArgs) => (
        (visits = 0),
        c.commit(k, ids, o),
        visits
      )
      const termCut = createPaintedSuffixCut()
      const termRows = rows.map((m) => trackPos({ ...plain(m.id, 1) }, undefined))
      const termO = (r: Msg[]) => commitOf(r, { hasJournal: undefined, readCurrent: undefined })
      eq(
        mk(2, () => run(termCut, 't', loaded, termO(termRows.slice()))),
        [0, 0]
      )
      const posCut = createPaintedSuffixCut()
      const counts = mk(2, () => run(posCut, 'p', loaded, commitOf(rows.slice())))
      const older = trackPos(plain('p-older', 0), { sequence: 0, index: 0 })
      counts.push(run(posCut, 'p', new Set(['p-older', ...loaded]), commitOf([older, ...rows])))
      eq(counts, [1, 0, 1])
    }
  })

  it('reconciles tA -> A and tB -> B disclosure aliases in one click and keeps another cut turn folded', () => {
    const r0 = [plain('c-row', 1), autoOpener(2, 'rB', 'B'), toolRow('tool-2', 3)]
    const messages = [...r0, autoOpener(4, 'rA', 'A'), toolRow('tool-1', 5)]
    const turnKeys = ['C', 'B', 'B', 'A', 'A']
    const pAB = { 'tool-1': 'tA', 'tool-2': 'tB' }
    const cut = nativeChatResolvePaintedCut(messages, turnKeys, partCut([5], undefined, pAB))
    const eff = (s: ReadonlySet<string>) =>
      reconcileNativeChatExpandedKeys(s, nativeChatReanchoredExpanded(s, cut))
    const click = (s: ReadonlySet<string>, k: string) =>
      toggleNativeChatExpandedKey(s, k, nativeChatReanchoredExpanded(s, cut))
    const turnStatuses = done({ A: 2, B: 3 })
    const draws = (s: ReadonlySet<string>, id = 'tool-1') => {
      const o = { turnKeys, turnStatuses, paintedCut: cut, expandedTurnKeys: eff(s) }
      return drawsId(build(messages, o).slots, id)
    }
    const [both, onlyTA] = [sOf('A', 'tA'), sOf('tA')]
    const [afterOne, closedTA] = [click(both, 'A'), click(onlyTA, 'A')]
    eq([[...eff(both)], draws(both), [...afterOne], draws(afterOne)], [['A'], true, [], false])
    const afterB = click(sOf('other', 'A', 'tA', 'B', 'tB'), 'B')
    const gM = [[...afterB], [...click(afterB, 'A')], draws(afterB, 'tool-2')]
    eq(gM, [['other', 'A'], ['other'], false])
    const gS = [draws(noSet), [...click(noSet, 'A')], draws(onlyTA), [...closedTA]]
    eq(gS, [false, ['A'], true, []])
    eq([draws(closedTA), [...click(closedTA, 'A')]], [false, ['A']])
    const mayFold = (s: ReadonlySet<string>) => nativeChatCutTurnMayFold('C', turnKeys, eff(s))
    eq([mayFold(onlyTA), mayFold(sOf('tA', 'tB')), mayFold(sOf('D', 'tA'))], [true, true, false])
  })

  it('resolves multiple expanded painted partial turns in one pass (<= 1x N) and 0 on toggle', () => {
    for (const count of [300, 3_000, 30_000]) {
      let hits = 0
      const track = (m: Msg, id = m.id) =>
        Object.defineProperty(m, 'id', { enumerable: true, get: () => ((hits += 1), id) })
      const head = [track(autoOpener(1, 'rB', 'B')), track(toolRow('tool-2', 2))]
      const tail = [track(autoOpener(count - 1, 'rA', 'A')), track(toolRow('tool-1', count))]
      const messages = [...head, ...mk(count - 4, (i) => track(plain(`o-${i}`, i + 3))), ...tail]
      const turnKeys = ['B', 'B', ...noTurns(count - 4), 'A', 'A']
      const rawCut = partCut([count], undefined, { 'tool-1': 'tA', 'tool-2': 'tB' })
      const expanded = sOf('tA', 'tB')
      hits = 0
      const cut = nativeChatResolvePaintedCut(messages, turnKeys, rawCut)
      const resolveHits = hits
      hits = 0
      expect(nativeChatResolvePaintedCut(messages, turnKeys, cut)).toBe(cut)
      const emptyCut = { frozenFoldBoundaries: bounds([count]) }
      const noPart = nativeChatResolvePaintedCut(messages, turnKeys, emptyCut)
      eq([resolveHits, hits, noPart?.resolvedPartialTurnKeys], [count, 0, undefined])
      const re = nativeChatReanchoredExpanded(expanded, cut)
      const eff = reconcileNativeChatExpandedKeys(expanded, re)
      const turnStatuses = done({ A: 2, B: 3 })
      const run = (paintedCut: Input['paintedCut'], expandedTurnKeys: ReadonlySet<string>) => {
        hits = 0
        const b = build(messages, { turnKeys, turnStatuses, paintedCut, expandedTurnKeys })
        const buildHits = hits
        const q = [b.quietTurnKeys.has('A'), b.quietTurnKeys.has('B')]
        const f = [b.foldedTurnOf('tool-1'), b.foldedTurnOf('tool-2')]
        const d = [drawsId(b.slots, 'tool-1'), drawsId(b.slots, 'tool-2')]
        return { hits: buildHits, state: [...q, ...f, ...d] }
      }
      const r1 = run(cut, eff)
      eq(r1.state, [false, false, undefined, undefined, true, true])
      const r2 = run(cut, toggleNativeChatExpandedKey(expanded, 'B', re))
      expect(r2.hits).toBeLessThanOrEqual(r1.hits)
      eq(r2.state, [false, false, undefined, 'B', true, false])
      const r3 = run(rawCut, expanded)
      expect(r3.hits - r1.hits).toBeLessThanOrEqual(count)
      eq(r3.state, [false, false, undefined, undefined, true, true])
    }
  })

  it('bounds boundary reads to O(B) per structural build and copies 0 prior nodes across B=1, 150, 750', () => {
    for (const count of [300, 3_000, 30_000]) {
      const rows = mk(count, (i) => upd(`u${i}`, i + 1, `d${i}`))
      for (const b of new Set([1, Math.ceil(count / 200), Math.ceil(count / 40)])) {
        const anchor = createPaintedSuffixCut()
        let prevHead: Bound | undefined
        let copied = 0
        for (let i = b - 1; i >= 0; i -= 1) {
          const slice = rows.slice(Math.floor((i * count) / b))
          anchor.commit('k', undefined, commitOf(slice, { turnKeys: [] }))
          const head = anchor.read('k')!.frozenFoldBoundaries!
          copied += Number(Boolean(prevHead && head.next !== prevHead))
          prevHead = head
        }
        const seqs: number[] = []
        for (let n: Bound | null = prevHead!; n !== null; n = n.next) {
          seqs.push(n.seq)
        }
        eq([copied, seqs.length], [0, b])
        let reads = 0
        const get: ProxyHandler<Bound>['get'] = (t, p, r) => (
          (reads += Number(p === 'seq' || p === 'next')),
          Reflect.get(t, p, r)
        )
        const wrap = (next: Bound | null, seq: number) => new Proxy({ seq, next }, { get })
        const cut = { frozenFoldBoundaries: seqs.reduceRight<Bound | null>(wrap, null)! }
        eq([build(rows, { paintedCut: cut }).slots.length, reads], [b, b === 1 ? 4 : 6 * b])
        reads = 0
        const ord = build(rows, { paintedCut: cut, botAnswers: false, botChat: false }).slots
        const joins = ord.filter((s) => s.kind === 'message' && s.followsActivity).length
        eq([ord.length, joins, reads], [count, count - b, 4 * b])
      }
    }
  })

  it('classifies mixed/reordered sequences identically to binary search and preserves alias + seam behavior', () => {
    const seqs = mk(150, (i) => (i + 1) * 10)
    const cut = { frozenFoldBoundaries: bounds(seqs), openingTailSeq: 1520, openingTailIndex: 2 }
    const cutC = createNativeChatCutZoneCursor(cut)!
    const preC = createNativeChatPrependZoneCursor(cut)!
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
    const mixedCut = nativeChatResolvePaintedCut(mixed, turnKeys, partCut([50, 100], 120))
    const built = buildA(mixed, turnKeys, { paintedCut: mixedCut, expandedTurnKeys: sOf('tA') })
    const got = msgSlots(built.slots).map((s) =>
      [s.message.id, s.message.mergedEvents?.map((e) => e.id).join(','), s.followsActivity].join(
        ':'
      )
    )
    eq(got, ['m2:m1:', 'm3::', 'm4::', 'A::true', 'tool-1::'])
  })

  it('preserves painted folds across transport reconnects and resets on replacement or trim', async () => {
    const [tail9, old39] = [seqJ('p', 101, 9), seqJ('old', 62, 39)]
    const h = await mountLiveCut(tail9, 109, 109)
    try {
      eq(foldCounts(h.result.current.slots), [9])
      const key9 = foldSlots(h.result.current.slots)[0]!.botUpdateKey
      h.prep(101, old39, 109)
      eq(foldCounts(h.sync().slots), [39, 9])
      const genBefore = h.store.getSnapshot().olderHistoryGeneration
      await h.reconnect(109)
      const after = foldSlots(h.sync().slots)
      const bumped = h.store.getSnapshot().olderHistoryGeneration > genBefore
      eq([h.opens(), bumped, foldCounts(after), after[1]!.botUpdateKey], [2, true, [39, 9], key9])
      h.store.trimUnusedHistory(100)
      eq(foldCounts(h.sync().slots), [39, 9])
      h.store.trimUnusedHistory(9)
      const trimmed = [h.sync().paintedCut, h.sync().paintedCut?.frozenFoldBoundaries]
      eq(trimmed, [undefined, { seq: 101, next: null }])
      h.prep(101, old39, 109)
      eq(foldCounts(h.sync().slots), [39, 9])
      const snapPage = pageOf([...tail9, ...seqJ('n', 110, 4)], 'tail', 113)
      h.send({ type: 'snapshot', sessionId: 's1', fence: 1, page: snapPage })
      const end = [foldCounts(h.sync().slots), h.sync().paintedCut?.frozenFoldBoundaries]
      eq([...end, h.sync(-1).paintedCut], [[13], { seq: 101, next: null }, undefined])
    } finally {
      h.dispose()
    }
  })

  it('preserves surviving boundaries and prepend protection after live-batch retention trims', async () => {
    const h = await mountLiveCut(seqJ('p', 1, 300), 300)
    try {
      eq(foldCounts(h.result.current.slots), [300])
      const gen0 = h.store.getSnapshot().state.transcriptGeneration
      h.send(batchEv(1153, seqJ('p', 301, 853)))
      const st = h.store.getSnapshot().state
      const after1 = [st.items[0]?.sequence, st.transcriptGeneration, foldCounts(h.sync().slots)]
      eq(after1, [130, gen0, [171, 853]])
      h.prep(130, seqJ('p', 1, 129), 1153)
      eq(foldCounts(h.sync().slots), [129, 171, 853])
      h.store.apply({ type: 'event', event: batchEv(1582, seqJ('p', 1154, 429)) })
      const after2 = [h.store.getSnapshot().state.items[0]?.sequence, foldCounts(h.sync().slots)]
      eq(after2, [430, [1153]])
      h.prep(430, seqJ('p', 301, 129), 1582)
      eq(foldCounts(h.sync().slots), [129, 1153])
      const paint = painter('v')
      const [r1, r201] = [seqUpd('p', 1, 200), seqUpd('p', 201, 100)]
      paint(r201)
      eq(foldCounts(paint([...r1, ...r201])), [200, 100])
      eq(foldCounts(paint([...r1.slice(129), ...r201])), [71, 100])
      eq(foldCounts(paint([...r1, ...r201])), [129, 71, 100])
      const tCut = createPaintedSuffixCut()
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
    try {
      const c1 = result.current
      eq([c1.quietTurnKeys.has('tA'), c1.foldedTurnOf('tool-A')], [false, 'tA'])
      eq(drawsId(tog('tA').slots, 'tool-A'), true)
      const pB = { st: { tB: 3, A: 2 }, p: 'tB', cut: 'tB' }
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
      const d4 = [
        [...c4.expandedTurnKeys],
        drawsId(c4.slots, 'tool-B1'),
        c4.foldedTurnOf('tool-B1')
      ]
      eq([...d4, drawsId(c4.slots, 'tool-A')], [['A'], false, 'B', true])
      const r5 = [oB, b1, b2]
      const r6 = [oB, b1, b2, plain('tail', 110)]
      const s5 = go({ rows: r5, turnKeys: ['B', 'B', 'B'], st: { B: 3 }, older: false })
      const p5 = [s5.quietTurnKeys.has('B'), parts()]
      const s6 = go({ rows: r6, turnKeys: ['B', 'B', 'B', undefined], st: { B: 3 }, older: false })
      go({ rows: [plain('p', 200)], turnKeys: [undefined], st: {}, older: false })
      const p6 = [...p5, s6.quietTurnKeys.has('B'), parts(s6.paintedCut), parts()]
      eq(p6, [false, ['tool-B1:tB'], false, ['tool-B1:tB'], []])
    } finally {
      cleanup()
    }
  })
})
