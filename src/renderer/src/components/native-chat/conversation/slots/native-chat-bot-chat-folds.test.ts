// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, merged failures, and redundant member scans across prepends/catch-up.
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { nativeChatTurnMembership } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  buildNativeChatTranscript,
  type NativeChatMessageSlot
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
const upd = (id: string, seq: number, dispatchId?: string) =>
  msg(id, seq, {
    role: 'system',
    blocks: txt(`Update ${id}`),
    agentStart: true,
    ...(dispatchId ? { agentStartDispatchId: dispatchId } : {})
  })
const seqUpd = (p: string, start: number, n: number) =>
  Array.from({ length: n }, (_, i) => upd(`${p}-${i + 1}`, start + i))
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
const worked = (workedSeconds: number) => ({
  startedAt: 1000,
  thinking: false,
  workedSeconds,
  verdict: 'success' as const
})
const statuses = (k: string, s: number) => ({ active: null, completedByTurn: { [k]: worked(s) } })
const baseInput = (
  messages: readonly NativeChatMessage[],
  o: Partial<NativeChatTranscriptSlotsInput> = {}
): NativeChatTranscriptSlotsInput => ({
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
const build = (m: readonly NativeChatMessage[], o?: Partial<NativeChatTranscriptSlotsInput>) =>
  buildNativeChatTranscript(baseInput(m, o))
const msgSlots = (s: readonly { kind: string }[]) =>
  s.filter((x): x is NativeChatMessageSlot => x.kind === 'message')
const foldSlots = (s: readonly { kind: string }[]) => msgSlots(s).filter((x) => !!x.updates)
const drawsId = (s: readonly { kind: string }[], id: string) =>
  msgSlots(s).some((x) => x.message.id === id && x.drawsMessage)

describe('bot chat fold stability across painted cuts', () => {
  it('keeps painted 9-update fold intact on prepend (never 9 -> 48 -> 61) and separates catch-up additions', () => {
    const p9 = seqUpd('p', 101, 9)
    const cut = { frozenFoldBoundarySeq: 101, openingTailSeq: 109, openingTailIndex: 0 }
    const foldsOf = (rows: readonly NativeChatMessage[], paintedCut?: typeof cut) =>
      foldSlots(build(rows, { paintedCut }).slots)
    const sig = (f: NativeChatMessageSlot[], at: number) => [
      f.map((s) => nativeChatBotFoldCount(s.updates!)),
      nativeChatBotFoldKey(f[at]!.updates!),
      f[at]!.botUpdateKey
    ]
    const opening = foldsOf(p9)
    const key = [nativeChatBotFoldKey(opening[0]!.updates!), opening[0]!.botUpdateKey]
    expect(sig(opening, 0)).toEqual([[9], ...key])
    const p39 = seqUpd('old1', 62, 39)
    const f1 = foldsOf([...p39, ...p9], cut)
    expect(sig(f1, 1)).toEqual([[39, 9], ...key])
    expect(f1[1]!.updates!.map((m) => m.id)).toEqual(p9.map((m) => m.id))
    const rows2 = [...seqUpd('old2', 49, 13), ...p39, ...p9, ...seqUpd('new', 110, 4)]
    expect(sig(foldsOf(rows2, cut), 1)).toEqual([[52, 9, 4], ...key])
  })

  it('splits same-dispatch event merging across both the prepend cut and opening tail cut', () => {
    const rows = [
      upd('d-old', 100, 'dispatch-1'),
      upd('d-painted-1', 101, 'dispatch-1'),
      upd('d-painted-2', 102, 'dispatch-1'),
      upd('d-catchup', 103, 'dispatch-1')
    ]
    const cut = { frozenFoldBoundarySeq: 101, openingTailSeq: 102, openingTailIndex: 0 }
    const got = msgSlots(build(rows, { paintedCut: cut }).slots).map((s) => [
      s.message.id,
      s.message.mergedEvents?.map((e) => e.id)
    ])
    expect(got).toEqual([
      ['d-old', undefined],
      ['d-painted-2', ['d-painted-1']],
      ['d-catchup', undefined]
    ])
  })

  it('flushes fading runs across the painted cut so a settling quiet turn never merges prepended and painted updates', () => {
    const rows = [upd('old-u', 100), toolRow('fading-tool', 100), ...seqUpd('p', 101, 2)]
    const built = build(rows, {
      turnKeys: [undefined, 'fading-turn', undefined, undefined],
      turnStatuses: statuses('fading-turn', 1),
      leavingTurns: new Map([['fading-turn', null]]),
      paintedCut: { frozenFoldBoundarySeq: 101 }
    })
    const f = foldSlots(built.slots)
    const oldLeaving = msgSlots(built.slots).find((s) => s.message.id === 'old-u')?.leaving
    const got = [oldLeaving, f.length, f[0]!.updates!.map((m) => m.id)]
    expect(got).toEqual([undefined, 1, ['p-1', 'p-2']])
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
      outcome: 'success' as const
    }
    const latestTurn = { itemId: 'tA', observedAt: 2, turn: turnBody }
    const mkItem = (
      itemId: string,
      sequence: number,
      body: AgentJournalRenderItem['body'],
      tid?: string
    ): AgentJournalRenderItem => ({
      itemId,
      revision: 1,
      sequence,
      observedAt: sequence,
      turnScope: tid ? { kind: 'turn', turnItemId: tid } : { kind: 'thread' },
      body
    })
    const member = (rows: readonly NativeChatMessage[], items: AgentJournalRenderItem[]) =>
      nativeChatTurnMembership(rows, { items, submissions: [], latestTurn })
    const toolItem = mkItem('tool-1', 101, { kind: 'tool-call', ...toolCall }, 'tA')
    const init = member([tool], [toolItem])
    const initBuilt = build([tool], {
      turnKeys: init.turnKeys,
      partialTurnKey: init.partialTurnKey,
      turnStatuses: statuses('tA', 2)
    })
    const initGot = [init.turnKeys, init.partialTurnKey, initBuilt.quietTurnKeys.has('tA')]
    expect(initGot).toEqual([['tA'], 'tA', false])
    const cut = createPaintedSuffixCut()
    cut.commit('chat:id:0', undefined, {
      readPhase: 'ready',
      hasDrawnSlots: true,
      readCurrent: true,
      structureRows: [tool],
      turnKeys: init.turnKeys,
      partialTurnKey: init.partialTurnKey
    })
    const failures = Array.from({ length: 6 }, (_, i) => failRow(`fail-${i + 1}`, 90 + i, `r${i}`))
    const afterRows = [autoOpener(1, 'a'), ...failures, tool]
    const after = member(afterRows, [
      mkItem('A', 1, { kind: 'message', role: 'user', blocks: txt('Run') }),
      mkItem('tA', 2, turnBody),
      toolItem
    ])
    const afterMeta = [after.turnKeys[0], after.turnKeys.at(-1), after.partialTurnKey]
    expect(afterMeta).toEqual(['A', 'A', undefined])
    const turnStatuses = statuses('A', 2)
    const buildAfter = (extra: Partial<NativeChatTranscriptSlotsInput> = {}) =>
      build(afterRows, { turnKeys: after.turnKeys, turnStatuses, ...extra })
    expect(buildAfter().quietTurnKeys.has('A')).toBe(true)
    const paintedCut = cut.read('chat:id:0', new Set(afterRows.map((m) => m.id)))
    const afterBuilt = buildAfter({ paintedCut })
    const slotA = msgSlots(afterBuilt.slots).find((s) => s.message.id === 'A')
    const ids = msgSlots(afterBuilt.slots).map((s) => s.message.id)
    const gotA = [afterBuilt.quietTurnKeys.has('A'), slotA?.status, slotA?.turnFolds]
    expect(gotA).toEqual([false, worked(2), true])
    expect(afterBuilt.foldedTurnOf('tool-1')).toBe('A')
    expect(ids).toEqual(['A', ...failures.map((f) => f.id)])
    const exp = buildAfter({ paintedCut, expandedTurnKeys: new Set(['tA']) })
    expect([exp.foldedTurnOf('tool-1'), drawsId(exp.slots, 'tool-1')]).toEqual([undefined, true])
  })

  it('does zero structural rebuilds per streamed token when stable cut scalars are passed', () => {
    const updates = seqUpd('u', 1, 300)
    const reply = msg('live-reply', 301, { state: 'running', blocks: txt('Hi') })
    const saved = [...updates, reply]
    const paintedCut = { frozenFoldBoundarySeq: 250, openingTailSeq: 301, openingTailIndex: 0 }
    const input = baseInput(saved, { paintedCut })
    const streamed = createNativeChatStreamedTranscript()
    const firstFoldSlot = streamed(input, saved, saved).slots[0]
    let current = saved
    for (let token = 1; token <= 50; token += 1) {
      const nextRows = [...updates, { ...reply, blocks: txt(`Hi ${'tok '.repeat(token)}`) }]
      noteRevisedInPlace(nextRows, current, [saved.length - 1])
      expect(streamed(input, saved, nextRows).slots[0]).toBe(firstFoldSlot)
      current = nextRows
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const rows = Array.from({ length: count }, (_, i) =>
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
        Object.defineProperty(m, 'id', {
          enumerable: true,
          get: () => ((hits += inFind ? 1 : 0), id)
        })
      const messages = [
        ...Array.from({ length: count - 2 }, (_, i) => track(plain(`o-${i}`, i + 1))),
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
      const turnKeys = [...Array.from({ length: count - 2 }, () => undefined), 'A', 'A']
      const turnStatuses = statuses('A', 2)
      const rawCut = {
        frozenFoldBoundarySeq: count,
        paintedPartialMemberId: 'tool-1',
        paintedPartialTurnKey: 'tA'
      }
      type Cut = NativeChatTranscriptSlotsInput['paintedCut']
      const run = (paintedCut: Cut, expandedTurnKeys: ReadonlySet<string>) =>
        build(messages, { turnKeys, turnStatuses, paintedCut, expandedTurnKeys })
      const out = (b: ReturnType<typeof build>) => [
        hits,
        b.foldedTurnOf('tool-1'),
        drawsId(b.slots, 'tool-1')
      ]
      const expanded = new Set(['tA'])
      const cut = nativeChatResolvePaintedCut(messages, turnKeys, rawCut)
      const reanchored = nativeChatReanchoredExpanded(expanded, cut)
      const built = run(cut, reanchored ? new Set([...expanded, reanchored.to]) : expanded)
      expect([built.quietTurnKeys.has('A'), ...out(built)]).toEqual([false, count, undefined, true])
      hits = 0
      const toggled = new Set(expanded)
      toggled.delete(reanchored?.to === 'A' ? reanchored.from : 'A')
      expect(out(run(cut, toggled))).toEqual([0, 'A', false])
      hits = 0
      expect(out(run(rawCut, expanded))).toEqual([count, undefined, true])
    }
  })
})
