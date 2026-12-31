// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, merged failures, and redundant member scans across prepends/catch-up.
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { nativeChatTurnMembership } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  buildNativeChatTranscript,
  type NativeChatMessageSlot as MsgSlot
} from './native-chat-transcript-slots'
import { nativeChatBotFoldCount, nativeChatBotFoldKey } from './native-chat-bot-chat-folds'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import {
  createPaintedSuffixCut,
  nativeChatReanchoredExpanded,
  nativeChatResolvePaintedCut,
  type NativeChatTranscriptSlotsInput
} from './native-chat-transcript-input'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'

const mk = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i))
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
  it('keeps painted 9-update fold intact on prepend (never 9 -> 48 -> 61) and separates catch-up additions', () => {
    const p9 = seqUpd('p', 101, 9)
    const p39 = seqUpd('old1', 62, 39)
    const cut = { frozenFoldBoundarySeq: 101, openingTailSeq: 109, openingTailIndex: 0 }
    const check = (rows: readonly NativeChatMessage[], at: number, paintedCut?: typeof cut) => {
      const f = foldSlots(build(rows, { paintedCut }).slots)
      const u = f[at]!.updates!
      const counts = f.map((s) => nativeChatBotFoldCount(s.updates!))
      return [counts, nativeChatBotFoldKey(u), f[at]!.botUpdateKey, u.map((m) => m.id)]
    }
    const [c0, ...k0] = check(p9, 0)
    expect(c0).toEqual([9])
    expect(check([...p39, ...p9], 1, cut)).toEqual([[39, 9], ...k0])
    const all = [...seqUpd('old2', 49, 13), ...p39, ...p9, ...seqUpd('new', 110, 4)]
    expect(check(all, 1, cut)).toEqual([[52, 9, 4], ...k0])
  })

  it('splits same-dispatch event merging across both the prepend cut and opening tail cut', () => {
    const ids = ['d-old', 'd-painted-1', 'd-painted-2', 'd-catchup']
    const rows = ids.map((id, i) => upd(id, 100 + i, 'dispatch-1'))
    const paintedCut = { frozenFoldBoundarySeq: 101, openingTailSeq: 102, openingTailIndex: 0 }
    const got = msgSlots(build(rows, { paintedCut }).slots).map((s) => [
      s.message.id,
      s.message.mergedEvents?.map((e) => e.id)
    ])
    const expected = [
      ['d-old', undefined],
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
      paintedCut: { frozenFoldBoundarySeq: 101 }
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

  it('does zero structural rebuilds per streamed token when stable cut scalars are passed', () => {
    const updates = seqUpd('u', 1, 300)
    const reply = msg('live-reply', 301, { state: 'running', blocks: txt('Hi') })
    const saved = [...updates, reply]
    const paintedCut = { frozenFoldBoundarySeq: 250, openingTailSeq: 301, openingTailIndex: 0 }
    const input = baseInput(saved, { paintedCut })
    const streamed = createNativeChatStreamedTranscript()
    const first = streamed(input, saved, saved).slots[0]
    let cur = saved
    for (let t = 1; t <= 50; t += 1) {
      const next = [...updates, { ...reply, blocks: txt(`Hi ${'tok '.repeat(t)}`) }]
      noteRevisedInPlace(next, cur, [saved.length - 1])
      expect(streamed(input, saved, next).slots[0]).toBe(first)
      cur = next
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const rows = mk(count, (i) =>
        Object.defineProperty(plain(`p-${i}`, i + 1), 'journalPosition', {
          enumerable: true,
          get: () => ((visits += 1), { sequence: i + 1, index: 0 })
        })
      )
      build(rows, { botChat: false, botAnswers: false, paintedCut: { frozenFoldBoundarySeq: 1 } })
      expect(visits).toBe(0)
    }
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
        frozenFoldBoundarySeq: count,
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
      const got = run(cut, re ? new Set([...expanded, re.to]) : expanded)
      expect(got).toEqual([false, count, undefined, true])
      hits = 0
      const toggled = new Set(expanded)
      toggled.delete(re?.to === 'A' ? re.from : 'A')
      expect(run(cut, toggled).slice(1)).toEqual([0, 'A', false])
      hits = 0
      expect(run(rawCut, expanded).slice(1)).toEqual([count, undefined, true])
    }
  })
})
