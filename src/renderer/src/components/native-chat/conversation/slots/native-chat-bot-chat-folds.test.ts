// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, merged failures, and redundant member scans across prepends/catch-up.
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { nativeChatTurnMembership } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  buildNativeChatTranscript,
  type NativeChatMessageSlot as MsgSlot,
  type NativeChatTranscriptSlot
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
  type NativeChatFoldBoundary,
  type NativeChatTranscriptSlotsInput
} from './native-chat-transcript-input'
import {
  reconcileNativeChatExpandedKey,
  toggleNativeChatExpandedKey
} from '../../messages/disclosure/native-chat-expanded-keys'
import { nativeChatCutTurnMayFold } from './use-native-chat-folded-cut-turn'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'

const mk = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i))
const bounds = (seqs: readonly number[]): NativeChatFoldBoundary | undefined =>
  seqs.reduceRight<NativeChatFoldBoundary | null>((next, seq) => ({ seq, next }), null) ?? undefined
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
const msg = (id: string, seq: number, f: Partial<NativeChatMessage> = {}): NativeChatMessage => ({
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
const upd = (id: string, seq: number, agentStartDispatchId?: string) =>
  msg(id, seq, {
    role: 'system',
    blocks: txt(`Update ${id}`),
    agentStart: true,
    from: { kind: 'agent', senders: [], orchestration: null },
    ...(agentStartDispatchId ? { agentStartDispatchId } : {})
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
const ok = 'success' as const
const worked = (s: number) => ({ startedAt: 1000, thinking: false, workedSeconds: s, verdict: ok })
const statuses = (k: string, s: number) => ({ active: null, completedByTurn: { [k]: worked(s) } })
type Input = NativeChatTranscriptSlotsInput
const baseInput = (messages: readonly NativeChatMessage[], o: Partial<Input> = {}): Input => ({
  messages,
  turnKeys: messages.map(() => undefined),
  liveTurnKey: undefined,
  receipts: new Map(),
  turnStatuses: { active: null, completedByTurn: {} },
  turnDiffs: new Map(),
  expandedTurnKeys: new Set(),
  isWorking: false,
  lifecycleWorking: false,
  botChat: true,
  botAnswers: true,
  ...o
})
const build = (m: readonly NativeChatMessage[], o?: Partial<Input>) =>
  buildNativeChatTranscript(baseInput(m, o))
const msgSlots = (s: readonly { kind: string }[]) =>
  s.filter((x): x is MsgSlot => x.kind === 'message')
const foldSlots = (s: readonly { kind: string }[]) => msgSlots(s).filter((x) => !!x.updates)
const drawsId = (s: readonly { kind: string }[], id: string) =>
  msgSlots(s).some((x) => x.message.id === id && x.drawsMessage)

describe('bot chat fold stability across painted cuts', () => {
  it('keeps painted 9-update and 39-update folds intact across prepends and separates catch-up additions', () => {
    const p9 = seqUpd('p', 101, 9)
    const p39 = seqUpd('old1', 62, 39)
    const cut1 = { frozenFoldBoundaries: bounds([101]), openingTailSeq: 109, openingTailIndex: 0 }
    const cut2 = {
      frozenFoldBoundaries: bounds([62, 101]),
      openingTailSeq: 109,
      openingTailIndex: 0
    }
    const check = (rows: readonly NativeChatMessage[], at: number, paintedCut?: typeof cut1) => {
      const f = foldSlots(build(rows, { paintedCut }).slots)
      const u = f[at]!.updates!
      const counts = f.map((s) => nativeChatBotFoldCount(s.updates!))
      return [counts, nativeChatBotFoldKey(u), f[at]!.botUpdateKey, u.map((m) => m.id)]
    }
    const [c0, ...k0] = check(p9, 0)
    expect(c0).toEqual([9])
    expect(check([...p39, ...p9], 1, cut1)).toEqual([[39, 9], ...k0])
    const all = [...seqUpd('old2', 49, 13), ...p39, ...p9, ...seqUpd('new', 110, 4)]
    expect(check(all, 2, cut2)).toEqual([[13, 39, 9, 4], ...k0])
  })

  it('keeps every painted prepended fold stable in count and vertical anchor across 3 prepends and catch-up', () => {
    const cut = createPaintedSuffixCut()
    const visitKey = 'bot-home:id:0'
    const ctx = {
      isVisible: true,
      readPhase: 'ready' as const,
      hasDrawnSlots: true,
      hasJournal: true,
      readCurrent: false
    }
    const readCatalog = plain('read-catalog', 125)
    const p9 = seqUpd('row-127', 127, 9)
    const p39 = seqUpd('row-86', 86, 39)
    const p23 = seqUpd('row-44', 44, 23)
    const failures = mk(6, (i) => failRow(`scheduled-${i + 1}`, 67 + i, `r-${i + 1}`))
    const p13 = seqUpd('row-73', 73, 13)
    const row37 = plain('row-37', 37)
    const p6 = seqUpd('row-38', 38, 6)
    const p4 = seqUpd('row-138', 138, 4)

    const paint = (rows: readonly NativeChatMessage[]) => {
      const loaded = new Set(rows.map((m) => m.id))
      const paintedCut = cut.read(visitKey, loaded)
      const built = build(rows, { paintedCut })
      cut.commit(visitKey, loaded, {
        ...ctx,
        structureRows: rows,
        turnKeys: rows.map(() => undefined)
      })
      return built.slots
    }
    const snap = (slots: readonly NativeChatTranscriptSlot[], id: string) => {
      const index = slots.findIndex((s) => s.kind === 'message' && s.message.id === id)
      const slot = slots[index]
      if (slot?.kind !== 'message') {
        throw new Error(`Expected message slot ${id}`)
      }
      return {
        count: nativeChatBotFoldCount(slot.updates!),
        foldKey: nativeChatBotFoldKey(slot.updates!),
        botUpdateKey: slot.botUpdateKey,
        memberIds: slot.updates!.map((m) => m.id),
        followsActivity: slot.followsActivity,
        estimatedHeight: slot.estimatedHeight,
        joinsAbove: nativeChatSlotJoinsActivityAbove({
          slot,
          previous: slots[index - 1],
          timedRowsAfter: undefined,
          markerKey: undefined
        })
      }
    }

    // Initial paint: row-127 (9 updates)
    const rows0 = [readCatalog, ...p9]
    const slots0 = paint(rows0)
    expect(foldSlots(slots0).map((s) => nativeChatBotFoldCount(s.updates!))).toEqual([9])
    const s127 = snap(slots0, 'row-127-1')
    expect([s127.followsActivity, s127.joinsAbove]).toEqual([undefined, false])

    // First prepend: row-86 (39 updates)
    const rows1 = [...p39, ...rows0]
    const slots1 = paint(rows1)
    expect(foldSlots(slots1).map((s) => nativeChatBotFoldCount(s.updates!))).toEqual([39, 9])
    const s86 = snap(slots1, 'row-86-1')
    expect([s86.followsActivity, s86.joinsAbove]).toEqual([undefined, false])
    expect(snap(slots1, 'row-127-1')).toEqual(s127)

    // Second prepend: row-44 (23), scheduled-1..6, row-73 (13) — row-86 must stay 39 and keep its 0px anchor
    const rows2 = [...p23, ...failures, ...p13, ...rows1]
    const slots2 = paint(rows2)
    expect(foldSlots(slots2).map((s) => nativeChatBotFoldCount(s.updates!))).toEqual([
      23, 13, 39, 9
    ])
    const s44 = snap(slots2, 'row-44-1')
    expect([s44.followsActivity, s44.joinsAbove]).toEqual([undefined, false])
    expect(snap(slots2, 'row-86-1')).toEqual(s86)
    expect(snap(slots2, 'row-127-1')).toEqual(s127)
    // Inside the newly prepended page 2, row-73 joins scheduled-6 above normally.
    const s73 = snap(slots2, 'row-73-1')
    expect([s73.followsActivity, s73.joinsAbove]).toEqual([true, true])

    // Third prepend: row-37, row-38 (6) — row-44 must stay 23 and keep its 0px anchor despite row-38 above
    const rows3 = [row37, ...p6, ...rows2]
    const slots3 = paint(rows3)
    expect(foldSlots(slots3).map((s) => nativeChatBotFoldCount(s.updates!))).toEqual([
      6, 23, 13, 39, 9
    ])
    expect(snap(slots3, 'row-44-1')).toEqual(s44)
    expect(snap(slots3, 'row-86-1')).toEqual(s86)
    expect(snap(slots3, 'row-127-1')).toEqual(s127)

    // Catch-up append: row-138 (4) stays separate from row-127 and joins row-127 without resizing row-127.
    const rows4 = [...rows3, ...p4]
    const slots4 = paint(rows4)
    expect(foldSlots(slots4).map((s) => nativeChatBotFoldCount(s.updates!))).toEqual([
      6, 23, 13, 39, 9, 4
    ])
    expect(snap(slots4, 'row-44-1')).toEqual(s44)
    expect(snap(slots4, 'row-86-1')).toEqual(s86)
    expect(snap(slots4, 'row-127-1')).toEqual(s127)
    const s138 = snap(slots4, 'row-138-1')
    expect([s138.followsActivity, s138.joinsAbove]).toEqual([true, true])
  })

  it('splits same-dispatch event merging across multiple prepend cuts and the opening tail cut', () => {
    const ids = ['d-old2', 'd-old1', 'd-painted-1', 'd-painted-2', 'd-catchup']
    const rows = ids.map((id, i) => upd(id, 99 + i, 'dispatch-1'))
    const paintedCut = {
      frozenFoldBoundaries: bounds([100, 101]),
      openingTailSeq: 102,
      openingTailIndex: 0
    }
    const got = msgSlots(build(rows, { paintedCut }).slots).map((s) => [
      s.message.id,
      s.message.mergedEvents?.map((e) => e.id)
    ])
    const expected = [
      ['d-old2', undefined],
      ['d-old1', undefined],
      ['d-painted-2', ['d-painted-1']],
      ['d-catchup', undefined]
    ]
    expect(got).toEqual(expected)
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
    type Body = AgentJournalRenderItem['body']
    const item = (
      itemId: string,
      seq: number,
      body: Body,
      tid?: string
    ): AgentJournalRenderItem => ({
      itemId,
      revision: 1,
      sequence: seq,
      observedAt: seq,
      turnScope: tid ? { kind: 'turn', turnItemId: tid } : { kind: 'thread' },
      body
    })
    const latestTurn = { itemId: 'tA', observedAt: 2, turn: turnBody }
    const member = (rows: readonly NativeChatMessage[], items: AgentJournalRenderItem[]) =>
      nativeChatTurnMembership(rows, { items, submissions: [], latestTurn })
    const toolItem = item('tool-1', 101, { kind: 'tool-call', ...toolCall }, 'tA')
    const init = member([tool], [toolItem])
    const initQ = build([tool], { ...init, turnStatuses: statuses('tA', 2) }).quietTurnKeys.has(
      'tA'
    )
    expect([init.turnKeys, init.partialTurnKey, initQ]).toEqual([['tA'], 'tA', false])
    const cut = createPaintedSuffixCut()
    const ctx = { readPhase: 'ready' as const, hasDrawnSlots: true, readCurrent: true }
    cut.commit('chat:id:0', undefined, { ...ctx, structureRows: [tool], ...init })
    const failures = mk(6, (i) => failRow(`fail-${i + 1}`, 90 + i, `r${i}`))
    const afterRows = [autoOpener(1, 'a'), ...failures, tool]
    const after = member(afterRows, [
      item('A', 1, { kind: 'message', role: 'user', blocks: txt('Run') }),
      item('tA', 2, turnBody),
      toolItem
    ])
    const afterMeta = [after.turnKeys[0], after.turnKeys.at(-1), after.partialTurnKey]
    expect(afterMeta).toEqual(['A', 'A', undefined])
    const buildAfter = (extra?: Partial<NativeChatTranscriptSlotsInput>) =>
      build(afterRows, { turnKeys: after.turnKeys, turnStatuses: statuses('A', 2), ...extra })
    expect(buildAfter().quietTurnKeys.has('A')).toBe(true)
    const paintedCut = cut.read('chat:id:0', new Set(afterRows.map((m) => m.id)))
    const res = buildAfter({ paintedCut })
    const slotA = msgSlots(res.slots).find((s) => s.message.id === 'A')
    const gotA = [res.quietTurnKeys.has('A'), slotA?.status, slotA?.turnFolds]
    expect([...gotA, res.foldedTurnOf('tool-1')]).toEqual([false, worked(2), true, 'A'])
    const ids = msgSlots(res.slots).map((s) => s.message.id)
    expect(ids).toEqual(['A', ...failures.map((f) => f.id)])
    const exp = buildAfter({ paintedCut, expandedTurnKeys: new Set(['tA']) })
    expect([exp.foldedTurnOf('tool-1'), drawsId(exp.slots, 'tool-1')]).toEqual([undefined, true])

    // A cut turn folded on open (#97907) was never painted; it is captured only once revealed.
    const cutFolded = createPaintedSuffixCut()
    cutFolded.commit('chat:id:1', undefined, {
      ...ctx,
      structureRows: [tool],
      ...init,
      foldedCutTurnKey: 'tA'
    })
    expect(cutFolded.read('chat:id:1')?.paintedPartialMemberId).toBeUndefined()
    cutFolded.commit('chat:id:1', undefined, { ...ctx, structureRows: [tool], ...init })
    expect(cutFolded.read('chat:id:1')?.paintedPartialMemberId).toBe('tool-1')
  })

  it('does zero structural rebuilds per streamed token across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      const updates = seqUpd('u', 1, count - 1)
      const reply = msg('live-reply', count, { state: 'running', blocks: txt('Hi') })
      const saved = [...updates, reply]
      const paintedCut = {
        frozenFoldBoundaries: bounds([100, 250]),
        openingTailSeq: count,
        openingTailIndex: 0
      }
      const input = baseInput(saved, { paintedCut })
      const streamed = createNativeChatStreamedTranscript()
      const initial = streamed(input, saved, saved)
      const first = initial.slots[0]
      let rebuilds = 0
      let cur = saved
      for (let t = 1; t <= 50; t += 1) {
        const next = [...updates, { ...reply, blocks: txt(`Hi ${'tok '.repeat(t)}`) }]
        noteRevisedInPlace(next, cur, [saved.length - 1])
        const patched = streamed(input, saved, next)
        if (patched.foldedTurnOf !== initial.foldedTurnOf) {
          rebuilds += 1
        }
        expect(patched.slots[0]).toBe(first)
        cur = next
      }
      expect(rebuilds).toBe(0)
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats and terminal commits across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const rows = mk(count, (i) =>
        Object.defineProperty(plain(`p-${i}`, i + 1), 'journalPosition', {
          enumerable: true,
          get: () => ((visits += 1), { sequence: i + 1, index: 0 })
        })
      )
      build(rows, {
        botChat: false,
        botAnswers: false,
        paintedCut: { frozenFoldBoundaries: bounds([1, 50, 100]) }
      })
      expect(visits).toBe(0)

      const turnKeys = mk(count, () => undefined)
      const terminalRows = rows.map((m) =>
        Object.defineProperty(
          { ...plain(m.id, 1), journalPosition: undefined },
          'journalPosition',
          {
            enumerable: true,
            get: () => ((visits += 1), undefined)
          }
        )
      )
      const loaded = new Set(rows.map((r) => r.id))
      const terminalCut = createPaintedSuffixCut()
      const terminalCounts: number[] = []
      for (let k = 0; k < 2; k += 1) {
        visits = 0
        terminalCut.commit('term', loaded, {
          isVisible: true,
          readPhase: 'ready',
          hasDrawnSlots: true,
          readCurrent: undefined,
          structureRows: terminalRows.slice(),
          turnKeys
        })
        terminalCounts.push(visits)
      }
      expect(terminalCounts).toEqual([0, 0])

      const positionedCut = createPaintedSuffixCut()
      const positionedCounts: number[] = []
      for (let k = 0; k < 2; k += 1) {
        visits = 0
        positionedCut.commit('pos', loaded, {
          isVisible: true,
          readPhase: 'ready',
          hasDrawnSlots: true,
          hasJournal: true,
          readCurrent: true,
          structureRows: rows.slice(),
          turnKeys
        })
        positionedCounts.push(visits)
      }
      // A subsequent prepend adds a boundary with 1 head read, not an O(N) scan.
      const prependedRow = Object.defineProperty(plain('p-older', 0), 'journalPosition', {
        enumerable: true,
        get: () => ((visits += 1), { sequence: 0, index: 0 })
      })
      const loadedWithPrepend = new Set(['p-older', ...loaded])
      visits = 0
      positionedCut.commit('pos', loadedWithPrepend, {
        isVisible: true,
        readPhase: 'ready',
        hasDrawnSlots: true,
        hasJournal: true,
        readCurrent: true,
        structureRows: [prependedRow, ...rows],
        turnKeys: [undefined, ...turnKeys]
      })
      positionedCounts.push(visits)
      expect(positionedCounts).toEqual([1, 0, 1])
    }
  })

  it('reconciles tA -> A disclosure aliases in one click and keeps another cut turn B folded', () => {
    const messages = [plain('b-row', 1), autoOpener(2, 'r'), toolRow('tool-1', 3)]
    const turnKeys = ['B', 'A', 'A']
    const cut = nativeChatResolvePaintedCut(messages, turnKeys, {
      frozenFoldBoundaries: bounds([3]),
      paintedPartialMemberId: 'tool-1',
      paintedPartialTurnKey: 'tA'
    })
    const effective = (stored: ReadonlySet<string>) => {
      const alias = nativeChatReanchoredExpanded(stored, cut)
      return alias ? reconcileNativeChatExpandedKey(stored, alias.from, alias.to) : stored
    }
    const clickA = (stored: ReadonlySet<string>) =>
      toggleNativeChatExpandedKey(stored, 'A', nativeChatReanchoredExpanded(stored, cut))
    const drawsTool = (stored: ReadonlySet<string>) =>
      drawsId(
        build(messages, {
          turnKeys,
          turnStatuses: statuses('A', 2),
          paintedCut: cut,
          expandedTurnKeys: effective(stored)
        }).slots,
        'tool-1'
      )

    // Both A and tA stored open: one click closes both and preserves unrelated expanded keys.
    const both = new Set(['A', 'tA'])
    expect([...effective(both)]).toEqual(['A'])
    expect(drawsTool(both)).toBe(true)
    const afterOneClick = clickA(both)
    expect([...afterOneClick]).toEqual([])
    expect(drawsTool(afterOneClick)).toBe(false)

    const withOther = new Set(['other', 'A', 'tA'])
    expect([...clickA(withOther)]).toEqual(['other'])

    // Empty stays closed; tA alone closes on first click and reopens on A.
    const empty = new Set<string>()
    expect(drawsTool(empty)).toBe(false)
    expect([...clickA(empty)]).toEqual(['A'])
    const onlyTA = new Set(['tA'])
    expect(drawsTool(onlyTA)).toBe(true)
    const closedTA = clickA(onlyTA)
    expect([...closedTA]).toEqual([])
    expect(drawsTool(closedTA)).toBe(false)
    expect([...clickA(closedTA)]).toEqual(['A'])

    // Stale tA reconciled to A does not look unloaded, so an older cut turn B stays folded.
    expect(nativeChatCutTurnMayFold('B', turnKeys, effective(onlyTA))).toBe(true)
    expect(nativeChatCutTurnMayFold('B', turnKeys, effective(both))).toBe(true)
    expect(nativeChatCutTurnMayFold('B', turnKeys, effective(new Set(['C', 'tA'])))).toBe(false)
  })

  it('resolves an expanded painted partial turn at most once per structural update (<= 1x N)', () => {
    for (const count of [300, 3_000, 30_000]) {
      let inFind = false
      let hits = 0
      const track = (m: NativeChatMessage, id = m.id) =>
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
      const turnKeys = [...mk(count - 2, () => undefined), 'A', 'A']
      const rawCut = {
        frozenFoldBoundaries: bounds([count]),
        paintedPartialMemberId: 'tool-1',
        paintedPartialTurnKey: 'tA'
      }
      const run = (paintedCut: Input['paintedCut'], expandedTurnKeys: ReadonlySet<string>) => {
        const b = build(messages, {
          turnKeys,
          turnStatuses: statuses('A', 2),
          paintedCut,
          expandedTurnKeys
        })
        const q = b.quietTurnKeys.has('A')
        return [q, hits, b.foldedTurnOf('tool-1'), drawsId(b.slots, 'tool-1')]
      }
      const expanded = new Set(['tA'])
      const cut = nativeChatResolvePaintedCut(messages, turnKeys, rawCut)
      const re = nativeChatReanchoredExpanded(expanded, cut)
      const got = run(cut, re ? reconcileNativeChatExpandedKey(expanded, re.from, re.to) : expanded)
      expect(got).toEqual([false, count, undefined, true])
      hits = 0
      const toggled = toggleNativeChatExpandedKey(expanded, 'A', re)
      expect(run(cut, toggled).slice(1)).toEqual([0, 'A', false])
      hits = 0
      expect(run(rawCut, expanded).slice(1)).toEqual([count, undefined, true])
    }
  })

  it('bounds boundary reads to O(B) per structural build and copies 0 prior nodes across B=1, 150, 750', () => {
    const ctx = {
      readCurrent: true,
      hasJournal: true,
      readPhase: 'ready',
      hasDrawnSlots: true,
      turnKeys: []
    }
    for (const count of [300, 3_000, 30_000]) {
      const rows = mk(count, (i) => upd(`u${i}`, i + 1, `d${i}`))
      for (const b of new Set([1, Math.ceil(count / 200), Math.ceil(count / 40)])) {
        const anchor = createPaintedSuffixCut()
        let prevHead: NativeChatFoldBoundary | undefined
        let copiedPrior = 0
        for (let i = b - 1; i >= 0; i -= 1) {
          anchor.commit('k', undefined, {
            ...ctx,
            structureRows: rows.slice(Math.floor((i * count) / b))
          })
          const head = anchor.read('k')!.frozenFoldBoundaries!
          copiedPrior += Number(Boolean(prevHead && head.next !== prevHead))
          prevHead = head
        }
        const seqs: number[] = []
        for (let n: NativeChatFoldBoundary | null = prevHead!; n !== null; n = n.next) {
          seqs.push(n.seq)
        }
        expect([copiedPrior, seqs.length]).toEqual([0, b])

        let reads = 0
        const proxied = seqs.reduceRight<NativeChatFoldBoundary | null>(
          (next, seq) =>
            new Proxy(
              { seq, next },
              {
                get: (t, p, r) => (
                  (reads += Number(p === 'seq' || p === 'next')),
                  Reflect.get(t, p, r)
                )
              }
            ),
          null
        )!
        const botSlots = build(rows, { paintedCut: { frozenFoldBoundaries: proxied } }).slots
        expect([botSlots.length, reads]).toEqual([b, b === 1 ? 4 : 6 * b])

        reads = 0
        const ordinary = build(rows, {
          paintedCut: { frozenFoldBoundaries: proxied },
          botAnswers: false,
          botChat: false
        }).slots
        const joins = ordinary.filter((s) => s.kind === 'message' && s.followsActivity).length
        expect([ordinary.length, joins, reads]).toEqual([count, count - b, 4 * b])
      }
    }
  })

  it('classifies mixed/reordered sequences identically to binary search and preserves alias + seam behavior', () => {
    const seqs = mk(150, (i) => (i + 1) * 10)
    const cut = { frozenFoldBoundaries: bounds(seqs), openingTailSeq: 1520, openingTailIndex: 2 }
    const cutCursor = createNativeChatCutZoneCursor(cut)!
    const prependCursor = createNativeChatPrependZoneCursor(cut)!
    const probeSeqs = [5, 10, 750, 1500, 1520, 1520, 1600, 45, 49, 50, 1495, 15, 1510, 0]
    for (const [at, sequence] of probeSeqs.entries()) {
      const index = at === 5 ? 3 : at === 4 ? 2 : 0
      const exp = seqs.filter((b) => b <= sequence).length
      const pastTail = sequence > 1520 || (sequence === 1520 && index > 2)
      expect(prependCursor({ sequence, index })).toBe(exp)
      expect(cutCursor({ sequence, index })).toBe(pastTail ? -1 : exp)
    }

    const mixed = [
      upd('m1', 105, 'd1'),
      upd('m2', 106, 'd1'),
      upd('m3', 55, 'd1'),
      upd('m4', 107, 'd1'),
      autoOpener(120, 'r'),
      toolRow('tool-1', 121)
    ]
    const turnKeys = [undefined, undefined, undefined, undefined, 'A', 'A']
    const mixedCut = nativeChatResolvePaintedCut(mixed, turnKeys, {
      frozenFoldBoundaries: bounds([50, 100]),
      openingTailSeq: 120,
      openingTailIndex: 0,
      paintedPartialMemberId: 'tool-1',
      paintedPartialTurnKey: 'tA'
    })
    const res = build(mixed, {
      turnKeys,
      turnStatuses: statuses('A', 2),
      paintedCut: mixedCut,
      expandedTurnKeys: new Set(['tA'])
    })
    const got = msgSlots(res.slots).map((s) => [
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
})
