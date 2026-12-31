// @vitest-environment happy-dom
// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, merged failures, reconnect resets, and redundant scans.
import { act, cleanup, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '#shared/agent-session/agent-session-wire'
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
  reconcileNativeChatExpandedKey,
  toggleNativeChatExpandedKey
} from '../../messages/disclosure/native-chat-expanded-keys'
import { nativeChatCutTurnMayFold } from './use-native-chat-folded-cut-turn'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'

type Msg = NativeChatMessage
type JItem = AgentJournalRenderItem
type CommitArgs = Parameters<ReturnType<typeof createPaintedSuffixCut>['commit']>[2]
const mk = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i))
const noop = () => {}
const noSet = new Set<string>()
const noTurns = (n: number) => mk(n, () => undefined)
const bounds = (seqs: readonly number[]): Bound | undefined =>
  seqs.reduceRight<Bound | null>((next, seq) => ({ seq, next }), null) ?? undefined
const autoRun = (runId: string) => ({
  runId,
  trigger: 'scheduled' as const,
  instructionsLength: 10,
  automation: {
    id: 'a1',
    name: 'Nightly',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 1000,
    dtstart: 1000,
    rrule: '',
    workspaceId: 'ws-1'
  }
})
const txt = (text: string) => [{ type: 'text' as const, text }]
const msg = (id: string, seq: number, f: Partial<Msg> = {}): Msg => ({
  id,
  role: 'assistant',
  blocks: [],
  timestamp: seq * 1000,
  source: 'transcript',
  journalPosition: { sequence: seq, index: 0 },
  ...f
})
const plain = (id: string, seq: number) => msg(id, seq, { state: 'completed', blocks: txt('R') })
const autoOpener = (seq: number, runId: string) =>
  msg('A', seq, { role: 'user', blocks: txt('Run'), automationRun: autoRun(runId) })
const upd = (id: string, seq: number, dispatchId?: string) =>
  msg(id, seq, {
    role: 'system',
    blocks: txt(`Update ${id}`),
    agentStart: true,
    from: { kind: 'agent', senders: [], orchestration: null },
    ...(dispatchId ? { agentStartDispatchId: dispatchId } : {})
  })
const seqUpd = (p: string, s: number, n: number) => mk(n, (i) => upd(`${p}-${i + 1}`, s + i))
const failRow = (id: string, seq: number, runId: string) =>
  msg(id, seq, {
    role: 'user',
    blocks: txt(`Failed ${runId}`),
    automationRunNotStarted: {
      run: autoRun(runId),
      actsFor: [{ kind: 'owner' }],
      error: 'Host busy',
      text: `Failed ${runId}`,
      at: seq * 1000
    }
  })
const toolCall = { name: 'Read', input: { path: 'a.ts' }, state: 'completed' as const }
const toolRow = (id: string, seq: number) =>
  msg(id, seq, { state: 'completed', blocks: [{ type: 'tool-call', callId: id, ...toolCall }] })
const jItem = (itemId: string, sequence: number, body?: JItem['body'], tid?: string): JItem => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: sequence,
  turnScope: tid ? { kind: 'turn', turnItemId: tid } : { kind: 'thread' },
  body: body ?? { kind: 'message', role: 'assistant', blocks: txt(itemId) }
})
const ok = 'success' as const
const worked = (s: number) => ({ startedAt: 1000, thinking: false, workedSeconds: s, verdict: ok })
const statuses = (k: string, s: number) => ({ active: null, completedByTurn: { [k]: worked(s) } })
const partCut = (seqs: readonly number[], openingTailSeq?: number) => ({
  frozenFoldBoundaries: bounds(seqs),
  ...(openingTailSeq !== undefined ? { openingTailSeq, openingTailIndex: 0 } : {}),
  paintedPartialMemberId: 'tool-1',
  paintedPartialTurnKey: 'tA'
})
const commitOf = (rows: readonly Msg[], extra: Partial<CommitArgs> = {}): CommitArgs => ({
  isVisible: true,
  readPhase: 'ready',
  hasDrawnSlots: true,
  hasJournal: true,
  readCurrent: true,
  structureRows: rows,
  turnKeys: noTurns(rows.length),
  ...extra
})
const baseDefaults = {
  liveTurnKey: undefined,
  receipts: new Map(),
  turnStatuses: { active: null, completedByTurn: {} },
  turnDiffs: new Map(),
  expandedTurnKeys: noSet,
  isWorking: false,
  lifecycleWorking: false,
  botChat: true,
  botAnswers: true
}
const baseInput = (messages: readonly Msg[], o: Partial<Input> = {}): Input => ({
  ...baseDefaults,
  messages,
  turnKeys: noTurns(messages.length),
  ...o
})
const build = (m: readonly Msg[], o?: Partial<Input>) => buildNativeChatTranscript(baseInput(m, o))
const buildA = (m: readonly Msg[], turnKeys: readonly (string | undefined)[], o?: Partial<Input>) =>
  build(m, { turnKeys, turnStatuses: statuses('A', 2), ...o })
const msgSlots = (s: readonly { kind: string }[]) =>
  s.filter((x): x is MsgSlot => x.kind === 'message')
const foldSlots = (s: readonly { kind: string }[]) => msgSlots(s).filter((x) => !!x.updates)
const foldCounts = (s: readonly { kind: string }[]) =>
  foldSlots(s).map((x) => nativeChatBotFoldCount(x.updates!))
const drawsId = (s: readonly { kind: string }[], id: string) =>
  msgSlots(s).some((x) => x.message.id === id && x.drawsMessage)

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
    expect(c0).toEqual([9])
    expect(check([...p39, ...p9], 1, cut1)).toEqual([[39, 9], ...k0])
    const all = [...seqUpd('old2', 49, 13), ...p39, ...p9, ...seqUpd('new', 110, 4)]
    expect(check(all, 2, cut2)).toEqual([[13, 39, 9, 4], ...k0])
  })

  it('keeps every painted prepended fold stable in count and vertical anchor across 3 prepends and catch-up', () => {
    const cut = createPaintedSuffixCut()
    const paint = (rows: readonly Msg[]) => {
      const ids = new Set(rows.map((m) => m.id))
      const built = build(rows, { paintedCut: cut.read('bot-home:id:0', ids) })
      cut.commit('bot-home:id:0', ids, commitOf(rows, { readCurrent: false }))
      return built.slots
    }
    const snap = (slots: readonly Slot[], id: string) => {
      const i = slots.findIndex((s) => s.kind === 'message' && s.message.id === id)
      const slot = slots[i]
      if (slot?.kind !== 'message') {
        throw new Error(id)
      }
      const args = { slot, previous: slots[i - 1], timedRowsAfter: undefined, markerKey: undefined }
      const u = slot.updates!
      return [
        nativeChatBotFoldCount(u),
        nativeChatBotFoldKey(u),
        slot.botUpdateKey,
        u.map((m) => m.id),
        slot.followsActivity,
        slot.estimatedHeight,
        nativeChatSlotJoinsActivityAbove(args)
      ] as const
    }
    const rows0 = [plain('read-catalog', 125), ...seqUpd('row-127', 127, 9)]
    const s0 = paint(rows0)
    const s127 = snap(s0, 'row-127-1')
    expect([foldCounts(s0), s127[4], s127[6]]).toEqual([[9], undefined, false])
    const rows1 = [...seqUpd('row-86', 86, 39), ...rows0]
    const s1 = paint(rows1)
    const s86 = snap(s1, 'row-86-1')
    expect([foldCounts(s1), s86[4], s86[6]]).toEqual([[39, 9], undefined, false])
    expect(snap(s1, 'row-127-1')).toEqual(s127)
    const fails = mk(6, (i) => failRow(`scheduled-${i + 1}`, 67 + i, `r-${i + 1}`))
    const rows2 = [...seqUpd('row-44', 44, 23), ...fails, ...seqUpd('row-73', 73, 13), ...rows1]
    const s2 = paint(rows2)
    const [s44, s73] = [snap(s2, 'row-44-1'), snap(s2, 'row-73-1')]
    expect([foldCounts(s2), s44[4], s44[6], s73[4], s73[6]]).toEqual([
      [23, 13, 39, 9],
      undefined,
      false,
      true,
      true
    ])
    expect([snap(s2, 'row-86-1'), snap(s2, 'row-127-1')]).toEqual([s86, s127])
    const rows3 = [plain('row-37', 37), ...seqUpd('row-38', 38, 6), ...rows2]
    const s3 = paint(rows3)
    const trio = (s: readonly Slot[]) => [
      snap(s, 'row-44-1'),
      snap(s, 'row-86-1'),
      snap(s, 'row-127-1')
    ]
    expect([foldCounts(s3), trio(s3)]).toEqual([
      [6, 23, 13, 39, 9],
      [s44, s86, s127]
    ])
    const s4 = paint([...rows3, ...seqUpd('row-138', 138, 4)])
    const s138 = snap(s4, 'row-138-1')
    expect([foldCounts(s4), s138[4], s138[6]]).toEqual([[6, 23, 13, 39, 9, 4], true, true])
    expect(trio(s4)).toEqual([s44, s86, s127])
  })

  it('splits same-dispatch event merging across multiple prepend cuts and the opening tail cut', () => {
    const ids = ['d-old2', 'd-old1', 'd-painted-1', 'd-painted-2', 'd-catchup']
    const rows = ids.map((id, i) => upd(id, 99 + i, 'dispatch-1'))
    const cut = {
      frozenFoldBoundaries: bounds([100, 101]),
      openingTailSeq: 102,
      openingTailIndex: 0
    }
    const got = msgSlots(build(rows, { paintedCut: cut }).slots).map((s) => [
      s.message.id,
      s.message.mergedEvents?.map((e) => e.id)
    ])
    const exp = [
      ['d-old2', undefined],
      ['d-old1', undefined],
      ['d-painted-2', ['d-painted-1']],
      ['d-catchup', undefined]
    ]
    expect(got).toEqual(exp)
  })

  it('flushes fading runs across the painted cut so a settling quiet turn never merges prepended and painted updates', () => {
    const rows = [upd('old-u', 100), toolRow('fading-tool', 100), ...seqUpd('p', 101, 2)]
    const { slots } = build(rows, {
      turnKeys: [undefined, 'fading-turn', undefined, undefined],
      turnStatuses: statuses('fading-turn', 1),
      leavingTurns: new Map([['fading-turn', null]]),
      paintedCut: { frozenFoldBoundaries: bounds([101]) }
    })
    const f = foldSlots(slots)
    const oldL = msgSlots(slots).find((s) => s.message.id === 'old-u')?.leaving
    expect([oldL, f.length, f[0]!.updates!.map((m) => m.id)]).toEqual([
      undefined,
      1,
      ['p-1', 'p-2']
    ])
  })

  it('keeps painted partial-turn tool visible across tA -> A reanchor on prepend and keeps failures distinct', () => {
    const tool = toolRow('tool-1', 101)
    const turnBody = {
      kind: 'turn' as const,
      turnId: 'tA',
      state: 'completed' as const,
      userItemId: 'A',
      startedAt: 1000,
      completedAt: 3000,
      outcome: ok
    }
    const latestTurn = { itemId: 'tA', observedAt: 2, turn: turnBody }
    const member = (rows: readonly Msg[], items: JItem[]) =>
      nativeChatTurnMembership(rows, { items, submissions: [], latestTurn })
    const toolItem = jItem('tool-1', 101, { kind: 'tool-call', ...toolCall }, 'tA')
    const init = member([tool], [toolItem])
    const initQ = build([tool], { ...init, turnStatuses: statuses('tA', 2) }).quietTurnKeys.has(
      'tA'
    )
    expect([init.turnKeys, init.partialTurnKey, initQ]).toEqual([['tA'], 'tA', false])
    const cut = createPaintedSuffixCut()
    cut.commit('chat:id:0', undefined, commitOf([tool], init))
    const fails = mk(6, (i) => failRow(`fail-${i + 1}`, 90 + i, `r${i}`))
    const afterRows = [autoOpener(1, 'a'), ...fails, tool]
    const userItem = jItem('A', 1, { kind: 'message', role: 'user', blocks: txt('Run') })
    const after = member(afterRows, [userItem, jItem('tA', 2, turnBody), toolItem])
    expect([after.turnKeys[0], after.turnKeys.at(-1), after.partialTurnKey]).toEqual([
      'A',
      'A',
      undefined
    ])
    const buildAfter = (o?: Partial<Input>) => buildA(afterRows, after.turnKeys, o)
    expect(buildAfter().quietTurnKeys.has('A')).toBe(true)
    const paintedCut = cut.read('chat:id:0', new Set(afterRows.map((m) => m.id)))
    const res = buildAfter({ paintedCut })
    const slotA = msgSlots(res.slots).find((s) => s.message.id === 'A')
    const gotA = [
      res.quietTurnKeys.has('A'),
      slotA?.status,
      slotA?.turnFolds,
      res.foldedTurnOf('tool-1')
    ]
    expect(gotA).toEqual([false, worked(2), true, 'A'])
    expect(msgSlots(res.slots).map((s) => s.message.id)).toEqual(['A', ...fails.map((f) => f.id)])
    const exp = buildAfter({ paintedCut, expandedTurnKeys: new Set(['tA']) })
    expect([exp.foldedTurnOf('tool-1'), drawsId(exp.slots, 'tool-1')]).toEqual([undefined, true])

    const cutFolded = createPaintedSuffixCut()
    cutFolded.commit('chat:id:1', undefined, commitOf([tool], { ...init, foldedCutTurnKey: 'tA' }))
    expect(cutFolded.read('chat:id:1')?.paintedPartialMemberId).toBeUndefined()
    cutFolded.commit('chat:id:1', undefined, commitOf([tool], init))
    expect(cutFolded.read('chat:id:1')?.paintedPartialMemberId).toBe('tool-1')
  })

  it('does zero structural rebuilds per streamed token across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      const updates = seqUpd('u', 1, count - 1)
      const reply = msg('live-reply', count, { state: 'running', blocks: txt('Hi') })
      const saved = [...updates, reply]
      const cut = {
        frozenFoldBoundaries: bounds([100, 250]),
        openingTailSeq: count,
        openingTailIndex: 0
      }
      const input = baseInput(saved, { paintedCut: cut })
      const streamed = createNativeChatStreamedTranscript()
      const init = streamed(input, saved, saved)
      let [rebuilds, cur] = [0, saved]
      for (let t = 1; t <= 50; t += 1) {
        const next = [...updates, { ...reply, blocks: txt(`Hi ${'tok '.repeat(t)}`) }]
        noteRevisedInPlace(next, cur, [saved.length - 1])
        const patched = streamed(input, saved, next)
        rebuilds += Number(patched.foldedTurnOf !== init.foldedTurnOf)
        expect(patched.slots[0]).toBe(init.slots[0])
        cur = next
      }
      expect(rebuilds).toBe(0)
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats and terminal commits across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const trackPos = (r: Msg, pos: Msg['journalPosition']) =>
        Object.defineProperty(r, 'journalPosition', {
          enumerable: true,
          get: () => ((visits += 1), pos)
        })
      const rows = mk(count, (i) => trackPos(plain(`p-${i}`, i + 1), { sequence: i + 1, index: 0 }))
      build(rows, {
        botChat: false,
        botAnswers: false,
        paintedCut: { frozenFoldBoundaries: bounds([1, 50, 100]) }
      })
      expect(visits).toBe(0)

      const loaded = new Set(rows.map((r) => r.id))
      const run = (
        c: ReturnType<typeof createPaintedSuffixCut>,
        k: string,
        ids: ReadonlySet<string>,
        o: CommitArgs
      ) => ((visits = 0), c.commit(k, ids, o), visits)
      const termCut = createPaintedSuffixCut()
      const termRows = rows.map((m) => trackPos({ ...plain(m.id, 1) }, undefined))
      const termO = (r: Msg[]) => commitOf(r, { hasJournal: undefined, readCurrent: undefined })
      expect(mk(2, () => run(termCut, 't', loaded, termO(termRows.slice())))).toEqual([0, 0])

      const posCut = createPaintedSuffixCut()
      const counts = mk(2, () => run(posCut, 'p', loaded, commitOf(rows.slice())))
      const older = trackPos(plain('p-older', 0), { sequence: 0, index: 0 })
      counts.push(run(posCut, 'p', new Set(['p-older', ...loaded]), commitOf([older, ...rows])))
      expect(counts).toEqual([1, 0, 1])
    }
  })

  it('reconciles tA -> A disclosure aliases in one click and keeps another cut turn B folded', () => {
    const messages = [plain('b-row', 1), autoOpener(2, 'r'), toolRow('tool-1', 3)]
    const turnKeys = ['B', 'A', 'A']
    const cut = nativeChatResolvePaintedCut(messages, turnKeys, partCut([3]))
    const eff = (s: ReadonlySet<string>) => {
      const a = nativeChatReanchoredExpanded(s, cut)
      return a ? reconcileNativeChatExpandedKey(s, a.from, a.to) : s
    }
    const clickA = (s: ReadonlySet<string>) =>
      toggleNativeChatExpandedKey(s, 'A', nativeChatReanchoredExpanded(s, cut))
    const draws = (s: ReadonlySet<string>) =>
      drawsId(
        buildA(messages, turnKeys, { paintedCut: cut, expandedTurnKeys: eff(s) }).slots,
        'tool-1'
      )
    const [both, onlyTA] = [new Set(['A', 'tA']), new Set(['tA'])]
    const [afterOne, closedTA] = [clickA(both), clickA(onlyTA)]
    const r1 = [[...eff(both)], draws(both), [...afterOne], draws(afterOne)]
    expect(r1).toEqual([['A'], true, [], false])
    expect([...clickA(new Set(['other', 'A', 'tA']))]).toEqual(['other'])
    const r2 = [draws(noSet), [...clickA(noSet)], draws(onlyTA), [...closedTA]]
    expect(r2).toEqual([false, ['A'], true, []])
    expect([draws(closedTA), [...clickA(closedTA)]]).toEqual([false, ['A']])
    const mayFold = (s: ReadonlySet<string>) => nativeChatCutTurnMayFold('B', turnKeys, eff(s))
    const r3 = [mayFold(onlyTA), mayFold(both), mayFold(new Set(['C', 'tA']))]
    expect(r3).toEqual([true, true, false])
  })

  it('resolves an expanded painted partial turn at most once per structural update (<= 1x N)', () => {
    for (const count of [300, 3_000, 30_000]) {
      let [inFind, hits] = [false, 0]
      const track = (m: Msg, id = m.id) =>
        Object.defineProperty(m, 'id', { enumerable: true, get: () => ((hits += +inFind), id) })
      const messages = [
        ...mk(count - 2, (i) => track(plain(`o-${i}`, i + 1))),
        track(autoOpener(count - 1, 'r')),
        track(toolRow('tool-1', count))
      ]
      const orig = messages.findIndex
      messages.findIndex = (...a) => {
        inFind = true
        try {
          return orig.apply(messages, a)
        } finally {
          inFind = false
        }
      }
      const turnKeys = [...noTurns(count - 2), 'A', 'A']
      const rawCut = partCut([count])
      const run = (paintedCut: Input['paintedCut'], expandedTurnKeys: ReadonlySet<string>) => {
        const b = buildA(messages, turnKeys, { paintedCut, expandedTurnKeys })
        return [
          b.quietTurnKeys.has('A'),
          hits,
          b.foldedTurnOf('tool-1'),
          drawsId(b.slots, 'tool-1')
        ]
      }
      const expanded = new Set(['tA'])
      const cut = nativeChatResolvePaintedCut(messages, turnKeys, rawCut)
      const re = nativeChatReanchoredExpanded(expanded, cut)
      const eff = re ? reconcileNativeChatExpandedKey(expanded, re.from, re.to) : expanded
      expect(run(cut, eff)).toEqual([false, count, undefined, true])
      hits = 0
      const toggled = toggleNativeChatExpandedKey(expanded, 'A', re)
      expect(run(cut, toggled).slice(1)).toEqual([0, 'A', false])
      hits = 0
      expect(run(rawCut, expanded).slice(1)).toEqual([count, undefined, true])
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
        expect([copied, seqs.length]).toEqual([0, b])

        let reads = 0
        const get: ProxyHandler<Bound>['get'] = (t, p, r) => (
          (reads += Number(p === 'seq' || p === 'next')),
          Reflect.get(t, p, r)
        )
        const proxied = seqs.reduceRight<Bound | null>(
          (next, seq) => new Proxy({ seq, next }, { get }),
          null
        )!
        const cut = { frozenFoldBoundaries: proxied }
        expect([build(rows, { paintedCut: cut }).slots.length, reads]).toEqual([
          b,
          b === 1 ? 4 : 6 * b
        ])
        reads = 0
        const ord = build(rows, { paintedCut: cut, botAnswers: false, botChat: false }).slots
        const joins = ord.filter((s) => s.kind === 'message' && s.followsActivity).length
        expect([ord.length, joins, reads]).toEqual([count, count - b, 4 * b])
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
      expect([preC({ sequence, index }), cutC({ sequence, index })]).toEqual([exp, past ? -1 : exp])
    }
    const mixed = [
      ...[105, 106, 55, 107].map((q, i) => upd(`m${i + 1}`, q, 'd1')),
      autoOpener(120, 'r'),
      toolRow('tool-1', 121)
    ]
    const turnKeys = [...noTurns(4), 'A', 'A']
    const mixedCut = nativeChatResolvePaintedCut(mixed, turnKeys, partCut([50, 100], 120))
    const built = buildA(mixed, turnKeys, {
      paintedCut: mixedCut,
      expandedTurnKeys: new Set(['tA'])
    })
    const got = msgSlots(built.slots).map((s) => [
      s.message.id,
      s.message.mergedEvents?.map((e) => e.id),
      s.followsActivity
    ])
    expect(got).toEqual([
      ['m2', ['m1'], undefined],
      ['m3', undefined, undefined],
      ['m4', undefined, undefined],
      ['A', undefined, true],
      ['tool-1', undefined, undefined]
    ])
  })

  it('preserves painted folds across transport reconnects and resets on replacement or trim', async () => {
    const cur = (sequence: number) => ({ epoch: 'e1', sequence })
    const pageOf = (items: JItem[], direction: 'tail' | 'before', seq: number) => {
      const [lo, hi] = [cur(items[0]!.sequence), cur(items.at(-1)!.sequence)]
      const meta = { sessionId: 's1', epoch: 'e1', removedItemIds: [], submissions: [] }
      const win = { oldest: lo, newest: hi, nextCursor: lo }
      return {
        ...meta,
        direction,
        liveCursor: cur(seq),
        items,
        window: win,
        hasOlder: direction === 'tail',
        hasNewer: false
      }
    }
    const store = createStructuredAgentSessionReadSnapshotStore({
      emit: noop,
      observeActivity: noop,
      canTrim: () => true
    })
    const tail9 = mk(9, (i) => jItem(`p-${i + 1}`, 101 + i))
    const old39 = mk(39, (i) => jItem(`old-${i + 1}`, 62 + i))
    store.apply({ type: 'history-page', page: pageOf(tail9, 'tail', 109) })
    let onEv: (e: AgentSessionSubscribeEvent) => void = noop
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
    const sendBatch = (seq: number) =>
      onEv({
        type: 'batch',
        sessionId: 's1',
        batch: { cursor: cur(seq), items: [], removedItemIds: [], submissions: [] }
      })
    const prop = (gen?: number) => {
      const s = store.getSnapshot()
      const rows = s.state.items.map((x) => upd(x.itemId, x.sequence))
      const session = {
        olderHistoryGeneration: s.olderHistoryGeneration,
        transcriptGeneration: gen ?? s.state.transcriptGeneration ?? 0,
        readCurrent: s.current
      }
      return { rows, session }
    }
    const useCut = ({ rows: structureRows, session }: ReturnType<typeof prop>) => {
      const [loaded, turnKeys] = [
        new Set(structureRows.map((m) => m.id)),
        noTurns(structureRows.length)
      ]
      const p = useNativeChatPaintedSuffixCut({
        transcriptKey: 'bot:s1::e1:0',
        session,
        loadedMessageIds: loaded,
        structureRows,
        turnKeys,
        expandedTurnKeys: noSet
      })
      const { slots } = build(structureRows, { paintedCut: p.paintedCut })
      const cArgs = commitOf(structureRows, {
        hasDrawnSlots: slots.length > 0,
        readCurrent: session.readCurrent,
        turnKeys
      })
      useNativeChatCommitPaintedSuffix(p.paintedSuffix, p.visitKey, loaded, cArgs)
      return { ...p, slots }
    }
    try {
      await Promise.resolve()
      sendBatch(109)
      const { result, rerender } = renderHook(useCut, { initialProps: prop() })
      const sync = (gen?: number) => (act(() => rerender(prop(gen))), result.current)
      const prep = () =>
        store.apply({
          type: 'older-page',
          requestedCursor: cur(101),
          page: pageOf(old39, 'before', 109)
        })
      expect(foldCounts(result.current.slots)).toEqual([9])
      const key9 = foldSlots(result.current.slots)[0]!.botUpdateKey
      prep()
      expect(foldCounts(sync().slots)).toEqual([39, 9])
      const genBefore = store.getSnapshot().olderHistoryGeneration
      onClose()
      retry()
      await Promise.resolve()
      sendBatch(109)
      expect([opens, store.getSnapshot().olderHistoryGeneration > genBefore]).toEqual([2, true])
      const after = foldSlots(sync().slots)
      expect([foldCounts(after), after[1]!.botUpdateKey]).toEqual([[39, 9], key9])
      store.trimUnusedHistory(100)
      expect(foldCounts(sync().slots)).toEqual([39, 9])
      store.trimUnusedHistory(9)
      const trimRes = [sync().paintedCut, sync().paintedCut?.frozenFoldBoundaries]
      expect(trimRes).toEqual([undefined, { seq: 101, next: null }])
      prep()
      expect(foldCounts(sync().slots)).toEqual([39, 9])
      const snapItems = [...tail9, ...mk(4, (i) => jItem(`n-${i + 1}`, 110 + i))]
      onEv({ type: 'snapshot', sessionId: 's1', fence: 1, page: pageOf(snapItems, 'tail', 113) })
      expect(foldCounts(sync().slots)).toEqual([13])
      expect(sync().paintedCut?.frozenFoldBoundaries).toEqual({ seq: 101, next: null })
      expect(sync(-1).paintedCut).toBeUndefined()
    } finally {
      live.dispose()
      cleanup()
    }
  })
})
