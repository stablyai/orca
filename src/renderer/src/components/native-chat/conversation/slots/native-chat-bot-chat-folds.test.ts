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

const updateMessage = (id: string, sequence: number, dispatchId?: string): NativeChatMessage => ({
  id,
  role: 'system',
  blocks: [{ type: 'text', text: `Update ${id}` }],
  timestamp: sequence * 1000,
  source: 'transcript',
  journalPosition: { sequence, index: 0 },
  agentStart: true,
  ...(dispatchId ? { agentStartDispatchId: dispatchId } : {})
})

const AUTOMATION = {
  id: 'auto-1',
  name: 'Nightly check',
  enabled: true,
  nextRunAt: 0,
  updatedAt: 1000,
  dtstart: 1000,
  rrule: '',
  workspaceId: 'ws-1'
}

const failedRunMessage = (id: string, sequence: number, runId: string): NativeChatMessage => ({
  id,
  role: 'user',
  blocks: [{ type: 'text', text: `Failed ${runId}` }],
  timestamp: sequence * 1000,
  source: 'transcript',
  journalPosition: { sequence, index: 0 },
  automationRunNotStarted: {
    run: { runId, automation: AUTOMATION, trigger: 'scheduled', instructionsLength: 10 },
    actsFor: [{ kind: 'owner' }],
    error: 'Host busy',
    text: `Failed ${runId}`,
    at: sequence * 1000
  }
})

const toolMessage = (id: string, sequence: number): NativeChatMessage => ({
  id,
  role: 'assistant',
  state: 'completed',
  blocks: [
    {
      type: 'tool-call',
      name: 'Read',
      input: { path: 'a.ts' },
      callId: `call-${id}`,
      state: 'completed'
    }
  ],
  timestamp: sequence * 1000,
  source: 'transcript',
  journalPosition: { sequence, index: 0 }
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

const foldSlots = (slots: readonly { kind: string; updates?: readonly NativeChatMessage[] }[]) =>
  slots.filter(
    (slot): slot is NativeChatMessageSlot => slot.kind === 'message' && Boolean(slot.updates)
  )

const messageSlots = (slots: readonly { kind: string }[]) =>
  slots.filter((slot): slot is NativeChatMessageSlot => slot.kind === 'message')

describe('bot chat fold stability across painted cuts', () => {
  it('keeps painted 9-update fold intact on prepend (never 9 -> 48 -> 61) and separates catch-up additions', () => {
    const paintedNine = Array.from({ length: 9 }, (_, i) => updateMessage(`p-${i + 1}`, 101 + i))
    const openingFolds = foldSlots(buildNativeChatTranscript(baseInput(paintedNine)).slots)
    expect(openingFolds).toHaveLength(1)
    expect(nativeChatBotFoldCount(openingFolds[0]!.updates!)).toBe(9)
    const openingDisclosureKey = nativeChatBotFoldKey(openingFolds[0]!.updates!)
    const openingSlotKey = openingFolds[0]!.botUpdateKey
    const cut = { frozenFoldBoundarySeq: 101, openingTailSeq: 109, openingTailIndex: 0 }

    const prepended39 = Array.from({ length: 39 }, (_, i) => updateMessage(`old1-${i + 1}`, 62 + i))
    const folds1 = foldSlots(
      buildNativeChatTranscript(baseInput([...prepended39, ...paintedNine], { paintedCut: cut }))
        .slots
    )
    expect(folds1.map((slot) => nativeChatBotFoldCount(slot.updates!))).toEqual([39, 9])
    expect(nativeChatBotFoldKey(folds1[1]!.updates!)).toBe(openingDisclosureKey)
    expect(folds1[1]!.botUpdateKey).toBe(openingSlotKey)
    expect(folds1[1]!.updates!.map((m) => m.id)).toEqual(paintedNine.map((m) => m.id))

    const prepended13 = Array.from({ length: 13 }, (_, i) => updateMessage(`old2-${i + 1}`, 49 + i))
    const catchUp4 = Array.from({ length: 4 }, (_, i) => updateMessage(`new-${i + 1}`, 110 + i))
    const folds2 = foldSlots(
      buildNativeChatTranscript(
        baseInput([...prepended13, ...prepended39, ...paintedNine, ...catchUp4], {
          paintedCut: cut
        })
      ).slots
    )
    expect(folds2.map((slot) => nativeChatBotFoldCount(slot.updates!))).toEqual([52, 9, 4])
    expect(nativeChatBotFoldKey(folds2[1]!.updates!)).toBe(openingDisclosureKey)
    expect(folds2[1]!.botUpdateKey).toBe(openingSlotKey)
  })

  it('splits same-dispatch event merging across both the prepend cut and opening tail cut', () => {
    const built = buildNativeChatTranscript(
      baseInput(
        [
          updateMessage('d-old', 100, 'dispatch-1'),
          updateMessage('d-painted-1', 101, 'dispatch-1'),
          updateMessage('d-painted-2', 102, 'dispatch-1'),
          updateMessage('d-catchup', 103, 'dispatch-1')
        ],
        { paintedCut: { frozenFoldBoundarySeq: 101, openingTailSeq: 102, openingTailIndex: 0 } }
      )
    )
    expect(
      messageSlots(built.slots).map((s) => ({
        id: s.message.id,
        merged: s.message.mergedEvents?.map((e) => e.id) ?? []
      }))
    ).toEqual([
      { id: 'd-old', merged: [] },
      { id: 'd-painted-2', merged: ['d-painted-1'] },
      { id: 'd-catchup', merged: [] }
    ])
  })

  it('flushes fading runs across the painted cut so a settling quiet turn never merges prepended and painted updates', () => {
    const built = buildNativeChatTranscript(
      baseInput(
        [
          updateMessage('old-u', 100),
          toolMessage('fading-tool', 100),
          updateMessage('p-1', 101),
          updateMessage('p-2', 102)
        ],
        {
          turnKeys: [undefined, 'fading-turn', undefined, undefined],
          turnStatuses: {
            active: null,
            completedByTurn: {
              'fading-turn': { startedAt: 1, thinking: false, workedSeconds: 1, verdict: 'success' }
            }
          },
          leavingTurns: new Map([['fading-turn', null]]),
          paintedCut: { frozenFoldBoundarySeq: 101 }
        }
      )
    )
    const oldSlot = messageSlots(built.slots).find((s) => s.message.id === 'old-u')
    const paintedFold = foldSlots(built.slots)
    expect(oldSlot?.leaving).toBeUndefined()
    expect(paintedFold).toHaveLength(1)
    expect(paintedFold[0]!.updates!.map((m) => m.id)).toEqual(['p-1', 'p-2'])
  })

  it('keeps painted partial-turn tool visible across tA -> A reanchor on prepend and keeps failures distinct', () => {
    const openerRow: NativeChatMessage = {
      id: 'A',
      role: 'user',
      blocks: [{ type: 'text', text: 'Run nightly check' }],
      timestamp: 1000,
      source: 'transcript',
      journalPosition: { sequence: 1, index: 0 },
      automationRun: {
        runId: 'run-a',
        automation: AUTOMATION,
        trigger: 'scheduled',
        instructionsLength: 10
      }
    }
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
      turnScope: AgentJournalRenderItem['turnScope'],
      body: AgentJournalRenderItem['body']
    ): AgentJournalRenderItem => ({
      itemId,
      revision: 1,
      sequence,
      observedAt: sequence,
      turnScope,
      body
    })
    const toolItem = item(
      'tool-1',
      101,
      { kind: 'turn', turnItemId: 'tA' },
      {
        kind: 'tool-call',
        name: 'Read',
        input: { path: 'a.ts' },
        state: 'completed'
      }
    )
    const status = {
      startedAt: 1000,
      thinking: false,
      workedSeconds: 2,
      verdict: 'success' as const
    }
    const initialMembership = nativeChatTurnMembership([toolRow], {
      items: [toolItem],
      submissions: [],
      latestTurn
    })
    expect(initialMembership.turnKeys).toEqual(['tA'])
    expect(initialMembership.partialTurnKey).toBe('tA')
    expect(
      buildNativeChatTranscript(
        baseInput([toolRow], {
          turnKeys: initialMembership.turnKeys,
          partialTurnKey: initialMembership.partialTurnKey,
          turnStatuses: { active: null, completedByTurn: { tA: status } }
        })
      ).quietTurnKeys.has('tA')
    ).toBe(false)

    const cut = createPaintedSuffixCut()
    cut.commit('chat:id:0', undefined, {
      readPhase: 'ready',
      hasDrawnSlots: true,
      readCurrent: true,
      structureRows: [toolRow],
      turnKeys: initialMembership.turnKeys,
      partialTurnKey: initialMembership.partialTurnKey
    })

    // Prepend automation opener A (seq 1), turn record tA (seq 2), and 6 failed runs (seq 90..95): tA reanchors to A.
    const openerItem = item(
      'A',
      1,
      { kind: 'thread' },
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Run nightly check' }]
      }
    )
    const turnItem = item('tA', 2, { kind: 'thread' }, latestTurn.turn)
    const failures = Array.from({ length: 6 }, (_, i) =>
      failedRunMessage(`fail-${i + 1}`, 90 + i, `run-${i + 1}`)
    )
    const afterMessages = [openerRow, ...failures, toolRow]
    const afterMembership = nativeChatTurnMembership(afterMessages, {
      items: [openerItem, turnItem, toolItem],
      submissions: [],
      latestTurn
    })
    expect([
      afterMembership.turnKeys[0],
      afterMembership.turnKeys.at(-1),
      afterMembership.partialTurnKey
    ]).toEqual(['A', 'A', undefined])

    const buildAfter = (extra: Partial<NativeChatTranscriptSlotsInput> = {}) =>
      buildNativeChatTranscript(
        baseInput(afterMessages, {
          turnKeys: afterMembership.turnKeys,
          turnStatuses: { active: null, completedByTurn: { A: status } },
          ...extra
        })
      )
    expect(buildAfter().quietTurnKeys.has('A')).toBe(true)

    const paintedCut = cut.read('chat:id:0', new Set(afterMessages.map((m) => m.id)))
    const afterBuilt = buildAfter({ paintedCut })
    const openerSlot = messageSlots(afterBuilt.slots).find((s) => s.message.id === 'A')
    expect([
      afterBuilt.quietTurnKeys.has('A'),
      openerSlot?.status,
      openerSlot?.turnFolds,
      afterBuilt.foldedTurnOf('tool-1')
    ]).toEqual([false, status, true, 'A'])
    expect(messageSlots(afterBuilt.slots).map((s) => s.message.id)).toEqual([
      'A',
      'fail-1',
      'fail-2',
      'fail-3',
      'fail-4',
      'fail-5',
      'fail-6'
    ])
    const expanded = buildAfter({ paintedCut, expandedTurnKeys: new Set(['A']) })
    expect(
      messageSlots(expanded.slots).some((s) => s.message.id === 'tool-1' && s.drawsMessage)
    ).toBe(true)
  })

  it('does zero structural rebuilds per streamed token when stable cut scalars are passed', () => {
    const updates = Array.from({ length: 300 }, (_, i) => updateMessage(`u-${i + 1}`, i + 1))
    const reply: NativeChatMessage = {
      id: 'live-reply',
      role: 'assistant',
      state: 'running',
      blocks: [{ type: 'text', text: 'Hello' }],
      timestamp: 500_000,
      source: 'transcript',
      journalPosition: { sequence: 301, index: 0 }
    }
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
        { ...reply, blocks: [{ type: 'text' as const, text: `Hello ${'tok '.repeat(token)}` }] }
      ]
      noteRevisedInPlace(nextRows, current, [saved.length - 1])
      expect(streamed(input, saved, nextRows).slots[0]).toBe(firstFoldSlot)
      current = nextRows
    }
  })

  it('adds zero extra journalPosition visits on ordinary chats across 300, 3,000, and 30,000 rows', () => {
    for (const count of [300, 3_000, 30_000]) {
      let visits = 0
      const messages: NativeChatMessage[] = Array.from({ length: count }, (_, i) => {
        const pos = { sequence: i + 1, index: 0 }
        const msg: NativeChatMessage = {
          id: `plain-${i + 1}`,
          role: 'assistant',
          state: 'completed',
          blocks: [{ type: 'text', text: `Reply ${i + 1}` }],
          timestamp: (i + 1) * 1000,
          source: 'transcript'
        }
        return Object.defineProperty(msg, 'journalPosition', {
          enumerable: true,
          get: () => ((visits += 1), pos)
        })
      })
      buildNativeChatTranscript(
        baseInput(messages, {
          botChat: false,
          botAnswers: false,
          paintedCut: { frozenFoldBoundarySeq: 1 }
        })
      )
      expect(visits).toBe(0)
    }
  })
})
