// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, and merged failures across prepends/catch-up.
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
  type NativeChatTranscriptSlotsInput
} from './native-chat-transcript-input'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'

const autoRun = (runId: string) => ({
  runId,
  automation: {
    id: 'auto-1',
    name: 'Nightly check',
    enabled: true,
    nextRunAt: 0,
    updatedAt: 1000,
    dtstart: 1000,
    rrule: '',
    workspaceId: 'ws-1'
  },
  trigger: 'scheduled' as const,
  instructionsLength: 10
})

const msg = (
  id: string,
  sequence: number,
  fields: Partial<NativeChatMessage>
): NativeChatMessage => ({
  id,
  role: 'assistant',
  blocks: [],
  timestamp: sequence * 1000,
  source: 'transcript',
  journalPosition: { sequence, index: 0 },
  ...fields
})

const updateMessage = (id: string, sequence: number, dispatchId?: string) =>
  msg(id, sequence, {
    role: 'system',
    blocks: [{ type: 'text', text: `Update ${id}` }],
    agentStart: true,
    ...(dispatchId ? { agentStartDispatchId: dispatchId } : {})
  })

const seqUpdates = (prefix: string, start: number, count: number) =>
  Array.from({ length: count }, (_, i) => updateMessage(`${prefix}-${i + 1}`, start + i))

const failedRunMessage = (id: string, sequence: number, runId: string) =>
  msg(id, sequence, {
    role: 'user',
    blocks: [{ type: 'text', text: `Failed ${runId}` }],
    automationRunNotStarted: {
      run: autoRun(runId),
      actsFor: [{ kind: 'owner' }],
      error: 'Host busy',
      text: `Failed ${runId}`,
      at: sequence * 1000
    }
  })

const toolMessage = (id: string, sequence: number) =>
  msg(id, sequence, {
    state: 'completed',
    blocks: [
      {
        type: 'tool-call',
        name: 'Read',
        input: { path: 'a.ts' },
        callId: `call-${id}`,
        state: 'completed'
      }
    ]
  })

const worked = (workedSeconds: number) => ({
  startedAt: 1000,
  thinking: false,
  workedSeconds,
  verdict: 'success' as const
})

const baseInput = (
  messages: readonly NativeChatMessage[],
  overrides: Partial<NativeChatTranscriptSlotsInput> = {}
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
  ...overrides
})

const build = (
  messages: readonly NativeChatMessage[],
  overrides: Partial<NativeChatTranscriptSlotsInput> = {}
) => buildNativeChatTranscript(baseInput(messages, overrides))

const messageSlots = (slots: readonly { kind: string }[]) =>
  slots.filter((slot): slot is NativeChatMessageSlot => slot.kind === 'message')

const foldSlots = (slots: readonly { kind: string }[]) =>
  messageSlots(slots).filter((slot) => Boolean(slot.updates))

describe('bot chat fold stability across painted cuts', () => {
  it('keeps painted 9-update fold intact on prepend (never 9 -> 48 -> 61) and separates catch-up additions', () => {
    const paintedNine = seqUpdates('p', 101, 9)
    const cut = { frozenFoldBoundarySeq: 101, openingTailSeq: 109, openingTailIndex: 0 }
    const foldsOf = (rows: readonly NativeChatMessage[], paintedCut?: typeof cut) =>
      foldSlots(build(rows, { paintedCut }).slots)
    const foldSig = (folds: NativeChatMessageSlot[], at: number) => [
      folds.map((s) => nativeChatBotFoldCount(s.updates!)),
      nativeChatBotFoldKey(folds[at]!.updates!),
      folds[at]!.botUpdateKey
    ]
    const opening = foldsOf(paintedNine)
    const expectedKey = [nativeChatBotFoldKey(opening[0]!.updates!), opening[0]!.botUpdateKey]
    expect(foldSig(opening, 0)).toEqual([[9], ...expectedKey])

    const prepended39 = seqUpdates('old1', 62, 39)
    const folds1 = foldsOf([...prepended39, ...paintedNine], cut)
    expect(foldSig(folds1, 1)).toEqual([[39, 9], ...expectedKey])
    expect(folds1[1]!.updates!.map((m) => m.id)).toEqual(paintedNine.map((m) => m.id))

    const folds2 = foldsOf(
      [...seqUpdates('old2', 49, 13), ...prepended39, ...paintedNine, ...seqUpdates('new', 110, 4)],
      cut
    )
    expect(foldSig(folds2, 1)).toEqual([[52, 9, 4], ...expectedKey])
  })

  it('splits same-dispatch event merging across both the prepend cut and opening tail cut', () => {
    const built = build(
      [
        updateMessage('d-old', 100, 'dispatch-1'),
        updateMessage('d-painted-1', 101, 'dispatch-1'),
        updateMessage('d-painted-2', 102, 'dispatch-1'),
        updateMessage('d-catchup', 103, 'dispatch-1')
      ],
      { paintedCut: { frozenFoldBoundarySeq: 101, openingTailSeq: 102, openingTailIndex: 0 } }
    )
    expect(
      messageSlots(built.slots).map((s) => [s.message.id, s.message.mergedEvents?.map((e) => e.id)])
    ).toEqual([
      ['d-old', undefined],
      ['d-painted-2', ['d-painted-1']],
      ['d-catchup', undefined]
    ])
  })

  it('flushes fading runs across the painted cut so a settling quiet turn never merges prepended and painted updates', () => {
    const built = build(
      [updateMessage('old-u', 100), toolMessage('fading-tool', 100), ...seqUpdates('p', 101, 2)],
      {
        turnKeys: [undefined, 'fading-turn', undefined, undefined],
        turnStatuses: { active: null, completedByTurn: { 'fading-turn': worked(1) } },
        leavingTurns: new Map([['fading-turn', null]]),
        paintedCut: { frozenFoldBoundarySeq: 101 }
      }
    )
    const paintedFold = foldSlots(built.slots)
    expect([
      messageSlots(built.slots).find((s) => s.message.id === 'old-u')?.leaving,
      paintedFold.length,
      paintedFold[0]!.updates!.map((m) => m.id)
    ]).toEqual([undefined, 1, ['p-1', 'p-2']])
  })

  it('keeps painted partial-turn tool visible across tA -> A reanchor on prepend and keeps failures distinct', () => {
    const openerRow = msg('A', 1, {
      role: 'user',
      blocks: [{ type: 'text', text: 'Run nightly check' }],
      automationRun: autoRun('run-a')
    })
    const toolRow = toolMessage('tool-1', 101)
    const latestTurn = {
      itemId: 'tA',
      observedAt: 2,
      turn: {
        kind: 'turn' as const,
        turnId: 'tA',
        state: 'completed' as const,
        userItemId: 'A',
        startedAt: 1000,
        completedAt: 3000,
        outcome: 'success' as const
      }
    }
    const item = (
      itemId: string,
      sequence: number,
      body: AgentJournalRenderItem['body'],
      turnItemId?: string
    ): AgentJournalRenderItem => ({
      itemId,
      revision: 1,
      sequence,
      observedAt: sequence,
      turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' },
      body
    })
    const toolItem = item(
      'tool-1',
      101,
      { kind: 'tool-call', name: 'Read', input: { path: 'a.ts' }, state: 'completed' },
      'tA'
    )
    const status = worked(2)
    const init = nativeChatTurnMembership([toolRow], {
      items: [toolItem],
      submissions: [],
      latestTurn
    })
    expect([
      init.turnKeys,
      init.partialTurnKey,
      build([toolRow], {
        turnKeys: init.turnKeys,
        partialTurnKey: init.partialTurnKey,
        turnStatuses: { active: null, completedByTurn: { tA: status } }
      }).quietTurnKeys.has('tA')
    ]).toEqual([['tA'], 'tA', false])

    const cut = createPaintedSuffixCut()
    cut.commit('chat:id:0', undefined, {
      readPhase: 'ready',
      hasDrawnSlots: true,
      readCurrent: true,
      structureRows: [toolRow],
      turnKeys: init.turnKeys,
      partialTurnKey: init.partialTurnKey
    })

    // Prepend automation opener A (seq 1), turn record tA (seq 2), and 6 failed runs (seq 90..95): tA reanchors to A.
    const openerItem = item('A', 1, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Run nightly check' }]
    })
    const failures = Array.from({ length: 6 }, (_, i) =>
      failedRunMessage(`fail-${i + 1}`, 90 + i, `run-${i + 1}`)
    )
    const afterMessages = [openerRow, ...failures, toolRow]
    const after = nativeChatTurnMembership(afterMessages, {
      items: [openerItem, item('tA', 2, latestTurn.turn), toolItem],
      submissions: [],
      latestTurn
    })
    expect([after.turnKeys[0], after.turnKeys.at(-1), after.partialTurnKey]).toEqual([
      'A',
      'A',
      undefined
    ])

    const buildAfter = (extra: Partial<NativeChatTranscriptSlotsInput> = {}) =>
      build(afterMessages, {
        turnKeys: after.turnKeys,
        turnStatuses: { active: null, completedByTurn: { A: status } },
        ...extra
      })
    expect(buildAfter().quietTurnKeys.has('A')).toBe(true)

    const paintedCut = cut.read('chat:id:0', new Set(afterMessages.map((m) => m.id)))
    const afterBuilt = buildAfter({ paintedCut })
    const openerSlot = messageSlots(afterBuilt.slots).find((s) => s.message.id === 'A')
    expect([
      afterBuilt.quietTurnKeys.has('A'),
      openerSlot?.status,
      openerSlot?.turnFolds,
      afterBuilt.foldedTurnOf('tool-1'),
      messageSlots(afterBuilt.slots).map((s) => s.message.id)
    ]).toEqual([false, status, true, 'A', ['A', ...failures.map((f) => f.id)]])
    expect(
      messageSlots(buildAfter({ paintedCut, expandedTurnKeys: new Set(['A']) }).slots).some(
        (s) => s.message.id === 'tool-1' && s.drawsMessage
      )
    ).toBe(true)
  })

  it('does zero structural rebuilds per streamed token when stable cut scalars are passed', () => {
    const updates = seqUpdates('u', 1, 300)
    const reply = msg('live-reply', 301, {
      state: 'running',
      blocks: [{ type: 'text', text: 'Hi' }]
    })
    const saved = [...updates, reply]
    const input = baseInput(saved, {
      paintedCut: { frozenFoldBoundarySeq: 250, openingTailSeq: 301, openingTailIndex: 0 }
    })
    const streamed = createNativeChatStreamedTranscript()
    const firstFoldSlot = streamed(input, saved, saved).slots[0]
    let current = saved
    for (let token = 1; token <= 50; token += 1) {
      const nextRows = [
        ...updates,
        { ...reply, blocks: [{ type: 'text' as const, text: `Hi ${'tok '.repeat(token)}` }] }
      ]
      noteRevisedInPlace(nextRows, current, [saved.length - 1])
      expect(streamed(input, saved, nextRows).slots[0]).toBe(firstFoldSlot)
      current = nextRows
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const messages = Array.from({ length: count }, (_, i) => {
        const pos = { sequence: i + 1, index: 0 }
        return Object.defineProperty(
          msg(`plain-${i + 1}`, i + 1, {
            state: 'completed',
            blocks: [{ type: 'text', text: 'R' }]
          }),
          'journalPosition',
          { enumerable: true, get: () => ((visits += 1), pos) }
        )
      })
      build(messages, {
        botChat: false,
        botAnswers: false,
        paintedCut: { frozenFoldBoundarySeq: 1 }
      })
      expect(visits).toBe(0)
    }
  })
})
