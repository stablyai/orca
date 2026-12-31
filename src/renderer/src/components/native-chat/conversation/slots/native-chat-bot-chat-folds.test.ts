// Catches fold count mutation (9 -> 48 -> 61 -> 62), vanished partial-turn tool rows, and merged failures across prepends/catch-up.
import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  buildNativeChatTranscript,
  type NativeChatMessageSlot
} from './native-chat-transcript-slots'
import { nativeChatBotFoldCount, nativeChatBotFoldKey } from './native-chat-bot-chat-folds'
import { createNativeChatStreamedTranscript } from './native-chat-transcript-streamed-slots'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'

function updateMessage(id: string, sequence: number, dispatchId?: string): NativeChatMessage {
  return {
    id,
    role: 'system',
    blocks: [{ type: 'text', text: `Update ${id}` }],
    timestamp: sequence * 1000,
    source: 'transcript',
    journalPosition: { sequence, index: 0 },
    agentStart: true,
    ...(dispatchId ? { agentStartDispatchId: dispatchId } : {})
  }
}

function failedRunMessage(id: string, sequence: number, runId: string): NativeChatMessage {
  return {
    id,
    role: 'user',
    blocks: [{ type: 'text', text: `Failed ${runId}` }],
    timestamp: sequence * 1000,
    source: 'transcript',
    journalPosition: { sequence, index: 0 },
    automationRunNotStarted: {
      run: {
        runId,
        automation: {
          id: 'auto-1',
          name: 'Nightly check',
          enabled: true,
          nextRunAt: 0,
          updatedAt: sequence * 1000,
          dtstart: sequence * 1000,
          rrule: '',
          workspaceId: 'ws-1'
        },
        trigger: 'scheduled',
        instructionsLength: 10
      },
      actsFor: [{ kind: 'owner' }],
      error: 'Host busy',
      text: `Failed ${runId}`,
      at: sequence * 1000
    }
  }
}

function toolMessage(id: string, sequence: number): NativeChatMessage {
  return {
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
  }
}

function baseInput(
  messages: readonly NativeChatMessage[],
  overrides: Partial<NativeChatTranscriptSlotsInput> = {}
): NativeChatTranscriptSlotsInput {
  return {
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
  }
}

const foldSlots = (slots: readonly { kind: string; updates?: readonly NativeChatMessage[] }[]) =>
  slots.filter(
    (slot): slot is NativeChatMessageSlot => slot.kind === 'message' && Boolean(slot.updates)
  )

describe('bot chat fold stability across painted cuts', () => {
  it('keeps painted 9-update fold intact on prepend (never 9 -> 48 -> 61) and separates catch-up additions', () => {
    const paintedNine = Array.from({ length: 9 }, (_, i) => updateMessage(`p-${i + 1}`, 101 + i))
    const opening = buildNativeChatTranscript(baseInput(paintedNine))
    const openingFolds = foldSlots(opening.slots)
    expect(openingFolds).toHaveLength(1)
    expect(nativeChatBotFoldCount(openingFolds[0]!.updates!)).toBe(9)
    const openingDisclosureKey = nativeChatBotFoldKey(openingFolds[0]!.updates!)
    const openingSlotKey = openingFolds[0]!.botUpdateKey

    // Prepend 39 older updates across the painted cut (seq 62..100).
    const prepended39 = Array.from({ length: 39 }, (_, i) => updateMessage(`old1-${i + 1}`, 62 + i))
    const afterPrepend1 = buildNativeChatTranscript(
      baseInput([...prepended39, ...paintedNine], {
        frozenFoldBoundarySeq: 101,
        openingTailSeq: 109,
        openingTailIndex: 0
      })
    )
    const folds1 = foldSlots(afterPrepend1.slots)
    expect(folds1.map((slot) => nativeChatBotFoldCount(slot.updates!))).toEqual([39, 9])
    expect(nativeChatBotFoldKey(folds1[1]!.updates!)).toBe(openingDisclosureKey)
    expect(folds1[1]!.botUpdateKey).toBe(openingSlotKey)
    expect(folds1[1]!.updates!.map((m) => m.id)).toEqual(paintedNine.map((m) => m.id))

    // Prepend 13 more updates (seq 49..61) + catch-up 4 updates beyond the painted tail (seq 110..113).
    const prepended13 = Array.from({ length: 13 }, (_, i) => updateMessage(`old2-${i + 1}`, 49 + i))
    const catchUp4 = Array.from({ length: 4 }, (_, i) => updateMessage(`new-${i + 1}`, 110 + i))
    const afterPrepend2AndCatchUp = buildNativeChatTranscript(
      baseInput([...prepended13, ...prepended39, ...paintedNine, ...catchUp4], {
        frozenFoldBoundarySeq: 101,
        openingTailSeq: 109,
        openingTailIndex: 0
      })
    )
    const folds2 = foldSlots(afterPrepend2AndCatchUp.slots)
    expect(folds2.map((slot) => nativeChatBotFoldCount(slot.updates!))).toEqual([52, 9, 4])
    expect(nativeChatBotFoldKey(folds2[1]!.updates!)).toBe(openingDisclosureKey)
    expect(folds2[1]!.botUpdateKey).toBe(openingSlotKey)
  })

  it('splits same-dispatch event merging across both the prepend cut and opening tail cut', () => {
    const messages = [
      updateMessage('d-old', 100, 'dispatch-1'),
      updateMessage('d-painted-1', 101, 'dispatch-1'),
      updateMessage('d-painted-2', 102, 'dispatch-1'),
      updateMessage('d-catchup', 103, 'dispatch-1')
    ]
    const built = buildNativeChatTranscript(
      baseInput(messages, {
        frozenFoldBoundarySeq: 101,
        openingTailSeq: 102,
        openingTailIndex: 0
      })
    )
    const drawnIds = built.slots
      .filter((s): s is NativeChatMessageSlot => s.kind === 'message')
      .map((s) => ({
        id: s.message.id,
        merged: s.message.mergedEvents?.map((e) => e.id) ?? []
      }))
    expect(drawnIds).toEqual([
      { id: 'd-old', merged: [] },
      { id: 'd-painted-2', merged: ['d-painted-1'] },
      { id: 'd-catchup', merged: [] }
    ])
  })

  it('flushes fading runs across the painted cut so a settling quiet turn never merges prepended and painted updates', () => {
    const oldUpdate = updateMessage('old-u', 100)
    const fadingTool = toolMessage('fading-tool', 100)
    const painted1 = updateMessage('p-1', 101)
    const painted2 = updateMessage('p-2', 102)
    const messages = [oldUpdate, fadingTool, painted1, painted2]
    const turnKeys = [undefined, 'fading-turn', undefined, undefined]
    const turnStatuses = {
      active: null,
      completedByTurn: {
        'fading-turn': {
          startedAt: 1,
          thinking: false,
          workedSeconds: 1,
          verdict: 'success' as const
        }
      }
    }
    const leavingTurns = new Map([['fading-turn', null]])
    const built = buildNativeChatTranscript(
      baseInput(messages, {
        turnKeys,
        turnStatuses,
        leavingTurns,
        frozenFoldBoundarySeq: 101
      })
    )
    const oldSlot = built.slots.find(
      (s): s is NativeChatMessageSlot => s.kind === 'message' && s.message.id === 'old-u'
    )
    const paintedFold = foldSlots(built.slots)
    // Prepended update stays separate (not absorbed as leaving: 'row' into the painted fold).
    expect(oldSlot?.leaving).toBeUndefined()
    expect(paintedFold).toHaveLength(1)
    expect(paintedFold[0]!.updates!.map((m) => m.id)).toEqual(['p-1', 'p-2'])
  })

  it('protects paintedPartialTurnKey from vanishing when prepend clears partialTurnKey, and keeps failures distinct', () => {
    const paintedTool = toolMessage('partial-tool', 101)
    const sixFailures = Array.from({ length: 6 }, (_, i) =>
      failedRunMessage(`fail-${i + 1}`, 90 + i, `run-${i + 1}`)
    )
    const messages = [...sixFailures, paintedTool]
    const turnKeys = [...sixFailures.map(() => undefined), 'turn-partial']
    const turnStatuses = {
      active: null,
      completedByTurn: {
        'turn-partial': {
          startedAt: 1,
          thinking: false,
          workedSeconds: 2,
          verdict: 'success' as const
        }
      }
    }

    // Without paintedPartialTurnKey (after prepend cleared partialTurnKey), the tool-only bot turn would vanish.
    const withoutProtection = buildNativeChatTranscript(
      baseInput(messages, { turnKeys, turnStatuses, partialTurnKey: undefined })
    )
    expect(
      withoutProtection.slots.some((s) => s.kind === 'message' && s.message.id === 'partial-tool')
    ).toBe(false)

    // With paintedPartialTurnKey, the already-painted tool row stays visible and all 6 failures stay distinct.
    const protectedBuilt = buildNativeChatTranscript(
      baseInput(messages, {
        turnKeys,
        turnStatuses,
        partialTurnKey: undefined,
        paintedPartialTurnKey: 'turn-partial',
        frozenFoldBoundarySeq: 101
      })
    )
    const renderedIds = protectedBuilt.slots
      .filter((s): s is NativeChatMessageSlot => s.kind === 'message')
      .map((s) => s.message.id)
    expect(renderedIds).toEqual([
      'fail-1',
      'fail-2',
      'fail-3',
      'fail-4',
      'fail-5',
      'fail-6',
      'partial-tool'
    ])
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
    const input: Omit<NativeChatTranscriptSlotsInput, 'messages'> = {
      ...baseInput(saved, {
        frozenFoldBoundarySeq: 250,
        openingTailSeq: 301,
        openingTailIndex: 0
      })
    }
    const streamed = createNativeChatStreamedTranscript()
    const first = streamed(input, saved, saved)
    const firstFoldSlot = first.slots[0]

    // Stream 50 tokens on the live reply while structure & scalars stay identical.
    let current = saved
    for (let token = 1; token <= 50; token += 1) {
      const nextReply: NativeChatMessage = {
        ...reply,
        blocks: [{ type: 'text', text: `Hello ${'tok '.repeat(token)}` }]
      }
      const nextRows = [...updates, nextReply]
      noteRevisedInPlace(nextRows, current, [saved.length - 1])
      const result = streamed(input, saved, nextRows)
      // Fold slot identity is preserved untouched (patched in place, zero structural rebuild).
      expect(result.slots[0]).toBe(firstFoldSlot)
      current = nextRows
    }
  })
})
