import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatResolvedPrompt } from '../../../../../../shared/native-chat/input/questions/native-chat-resolution-receipt'
import type {
  NativeChatMessageSlot,
  NativeChatSubagentHeadSlot,
  NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'
import {
  ASSISTANT_RESPONSE_SNAP_TOLERANCE_PX,
  collectAssistantResponseTargets,
  resolveAssistantResponseJumpTarget,
  type AssistantResponseTarget
} from './native-chat-assistant-response-navigation'

function makeMessage(
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatMessage['blocks']
): NativeChatMessage {
  return {
    id,
    role,
    blocks,
    timestamp: 1000,
    source: 'transcript'
  }
}

function makeTextMessage(
  id: string,
  role: NativeChatMessage['role'],
  text: string
): NativeChatMessage {
  return makeMessage(id, role, [{ type: 'text', text }])
}

function makeToolMessage(id: string): NativeChatMessage {
  return makeMessage(id, 'assistant', [
    { type: 'tool-call', name: 'Read', input: { path: 'a.ts' } }
  ])
}

function makeImageMessage(id: string): NativeChatMessage {
  return makeMessage(id, 'assistant', [
    { type: 'image-ref', id: 'img-1', mimeType: 'image/png', filename: 'shot.png' }
  ])
}

function makeApprovalReceipt(): NativeChatResolvedPrompt {
  return {
    kind: 'approval',
    title: 'Allow Read',
    detail: null,
    options: [],
    resolution: { state: 'resolved', selectedOptionId: 'allow' }
  }
}

function makeMessageSlot(
  message: NativeChatMessage,
  overrides: Partial<NativeChatMessageSlot> = {}
): NativeChatMessageSlot {
  return {
    kind: 'message',
    message,
    turnKey: undefined,
    activeTurnIsWorking: false,
    trailingRun: false,
    receipt: undefined,
    status: undefined,
    folded: false,
    drawsMessage: true,
    turnFolds: false,
    turnDiff: undefined,
    estimatedHeight: 80,
    ...overrides
  }
}

function makeSubagentSlot(agentId: string, turnKey?: string): NativeChatSubagentHeadSlot {
  return {
    kind: 'subagent',
    agentId,
    turnKey,
    entry: undefined,
    estimatedHeight: 40
  }
}

describe('collectAssistantResponseTargets', () => {
  it('picks one target per assistant turn, skipping user rows, folded rows, receipts, and leading work runs', () => {
    const tool1 = makeToolMessage('t1-tool')
    const slots: NativeChatTranscriptSlot[] = [
      makeMessageSlot(makeTextMessage('u1', 'user', 'first prompt'), { turnKey: 'turn-1' }),
      makeMessageSlot(tool1, { turnKey: 'turn-1', workRun: [tool1] }),
      makeMessageSlot(makeTextMessage('t1-receipt', 'assistant', 'approved'), {
        turnKey: 'turn-1',
        receipt: makeApprovalReceipt()
      }),
      makeMessageSlot(makeTextMessage('t1-folded', 'assistant', 'folded prose'), {
        turnKey: 'turn-1',
        folded: true,
        drawsMessage: false
      }),
      makeMessageSlot(makeTextMessage('t1-prose-1', 'assistant', 'first visible reply'), {
        turnKey: 'turn-1'
      }),
      makeMessageSlot(makeTextMessage('t1-prose-2', 'assistant', 'second prose paragraph'), {
        turnKey: 'turn-1'
      }),
      makeSubagentSlot('sub-1', 'turn-1'),
      makeMessageSlot(makeTextMessage('u2', 'user', 'show screenshot'), { turnKey: 'turn-2' }),
      makeMessageSlot(makeImageMessage('t2-img'), { turnKey: 'turn-2' })
    ]

    expect(collectAssistantResponseTargets(slots)).toEqual([
      { slotIndex: 4, messageId: 't1-prose-1' },
      { slotIndex: 8, messageId: 't2-img' }
    ])
  })

  it('falls back to the first drawn assistant slot on a tool-only turn', () => {
    const tool1 = makeToolMessage('tool-1')
    const tool2 = makeToolMessage('tool-2')
    const slots: NativeChatTranscriptSlot[] = [
      makeMessageSlot(makeTextMessage('u1', 'user', 'run tool'), { turnKey: 'turn-tool' }),
      makeMessageSlot(tool1, { turnKey: 'turn-tool', workRun: [tool1] }),
      makeMessageSlot(tool2, { turnKey: 'turn-tool' })
    ]

    expect(collectAssistantResponseTargets(slots)).toEqual([{ slotIndex: 1, messageId: 'tool-1' }])
  })

  it('groups contiguous turnKey-less assistant slots and splits across non-assistant or different-turn slots', () => {
    const tool = makeToolMessage('unturned-tool')
    const slots: NativeChatTranscriptSlot[] = [
      makeMessageSlot(tool, { workRun: [tool] }),
      makeMessageSlot(makeTextMessage('unturned-prose-1', 'assistant', 'first answer')),
      makeMessageSlot(makeTextMessage('unturned-prose-2', 'assistant', 'continuation')),
      makeMessageSlot(makeTextMessage('u-mid', 'user', 'next question')),
      makeMessageSlot(makeTextMessage('unturned-prose-3', 'assistant', 'second answer')),
      makeMessageSlot(makeTextMessage('turned-prose', 'assistant', 'turned answer'), {
        turnKey: 'turn-a'
      }),
      makeMessageSlot(makeTextMessage('unturned-prose-4', 'assistant', 'third answer'))
    ]

    expect(collectAssistantResponseTargets(slots)).toEqual([
      { slotIndex: 1, messageId: 'unturned-prose-1' },
      { slotIndex: 4, messageId: 'unturned-prose-3' },
      { slotIndex: 5, messageId: 'turned-prose' },
      { slotIndex: 6, messageId: 'unturned-prose-4' }
    ])
  })

  it('returns targets in ascending transcript slotIndex order when assistant turns interleave', () => {
    const turnATool = makeToolMessage('turn-a-tool')
    const slots: NativeChatTranscriptSlot[] = [
      makeMessageSlot(turnATool, { turnKey: 'turn-a', workRun: [turnATool] }),
      makeMessageSlot(makeTextMessage('turn-b-prose', 'assistant', 'turn B prose'), {
        turnKey: 'turn-b'
      }),
      makeMessageSlot(makeTextMessage('turn-a-prose', 'assistant', 'turn A prose'), {
        turnKey: 'turn-a'
      })
    ]

    const targets = collectAssistantResponseTargets(slots)
    expect(targets).toEqual([
      { slotIndex: 1, messageId: 'turn-b-prose' },
      { slotIndex: 2, messageId: 'turn-a-prose' }
    ])

    const offsets = (map: Record<number, number>) => (slotIndex: number) => map[slotIndex] ?? null

    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'previous',
        scrollTop: 540,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: offsets({ 1: -500, 2: -40 })
      })
    ).toEqual({ slotIndex: 2, messageId: 'turn-a-prose' })

    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'next',
        scrollTop: 100,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: offsets({ 1: 100, 2: 300 })
      })
    ).toEqual({ slotIndex: 1, messageId: 'turn-b-prose' })

    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'previous',
        scrollTop: 540,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: () => null,
        activeJumpMessageId: 'turn-a-prose'
      })
    ).toEqual({ slotIndex: 1, messageId: 'turn-b-prose' })

    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'next',
        scrollTop: 100,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: () => null,
        activeJumpMessageId: 'turn-b-prose'
      })
    ).toEqual({ slotIndex: 2, messageId: 'turn-a-prose' })
  })
})

describe('resolveAssistantResponseJumpTarget', () => {
  const targets: readonly AssistantResponseTarget[] = [
    { slotIndex: 1, messageId: 'a1' },
    { slotIndex: 4, messageId: 'a2' },
    { slotIndex: 7, messageId: 'a3' }
  ]

  it('returns null when there are no assistant targets', () => {
    expect(
      resolveAssistantResponseJumpTarget({
        targets: [],
        direction: 'previous',
        scrollTop: 200,
        clientHeight: 400,
        scrollHeight: 1200,
        virtualItems: [],
        rowTopOffset: () => null
      })
    ).toBeNull()
    expect(
      resolveAssistantResponseJumpTarget({
        targets: [],
        direction: 'next',
        scrollTop: 200,
        clientHeight: 400,
        scrollHeight: 1200,
        virtualItems: [],
        rowTopOffset: () => null
      })
    ).toBeNull()
  })

  it('snaps to the current response start on previous when scrolled > 24px below its top, and steps earlier within <= 24px', () => {
    expect(ASSISTANT_RESPONSE_SNAP_TOLERANCE_PX).toBe(24)

    const offsets = (map: Record<number, number>) => (slotIndex: number) => map[slotIndex] ?? null

    // Scrolled 40px past a2's top: snap back to a2's start.
    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'previous',
        scrollTop: 540,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: offsets({ 1: -500, 4: -40, 7: 360 })
      })
    ).toEqual({ slotIndex: 4, messageId: 'a2' })

    // Within tolerance (-24, -10, 0, +5) of a2's top: step to previous response a1.
    for (const currentDelta of [-24, -10, 0, 5]) {
      expect(
        resolveAssistantResponseJumpTarget({
          targets,
          direction: 'previous',
          scrollTop: 500,
          clientHeight: 400,
          scrollHeight: 1600,
          virtualItems: [],
          rowTopOffset: offsets({ 1: -460, 4: currentDelta, 7: 400 })
        })
      ).toEqual({ slotIndex: 1, messageId: 'a1' })
    }

    // At or above the first assistant response: nowhere earlier to go.
    for (const firstDelta of [-10, 0, 40]) {
      expect(
        resolveAssistantResponseJumpTarget({
          targets,
          direction: 'previous',
          scrollTop: 0,
          clientHeight: 400,
          scrollHeight: 1600,
          virtualItems: [],
          rowTopOffset: offsets({ 1: firstDelta, 4: 460, 7: 900 })
        })
      ).toBeNull()
    }
  })

  it('steps to the next response with delta > 24px and returns null at the last response or clamped bottom', () => {
    const offsets = (map: Record<number, number>) => (slotIndex: number) => map[slotIndex] ?? null

    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'next',
        scrollTop: 500,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: offsets({ 1: -460, 4: 10, 7: 320 })
      })
    ).toEqual({ slotIndex: 7, messageId: 'a3' })

    // At the last assistant response.
    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'next',
        scrollTop: 820,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: offsets({ 1: -780, 4: -310, 7: 0 })
      })
    ).toBeNull()

    // Clamped at bottom: even if a3 sits > 24px below viewport top, next is a no-op.
    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'next',
        scrollTop: 1200,
        clientHeight: 400,
        scrollHeight: 1600,
        virtualItems: [],
        rowTopOffset: offsets({ 1: -780, 4: -310, 7: 120 })
      })
    ).toBeNull()
  })

  it('handles offscreen virtualized rows above and below virtualItems and empty virtualItems fallback', () => {
    const virtualItems = [
      { index: 3, start: 400 },
      { index: 4, start: 500 },
      { index: 5, start: 700 }
    ]

    // a2 is at virtual start 500; scrollTop 510 => delta -10 (within 24px), so previous jumps offscreen to a1.
    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'previous',
        scrollTop: 510,
        clientHeight: 400,
        scrollHeight: 2000,
        virtualItems,
        rowTopOffset: () => null
      })
    ).toEqual({ slotIndex: 1, messageId: 'a1' })

    // Next jumps offscreen below virtualItems to a3.
    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'next',
        scrollTop: 510,
        clientHeight: 400,
        scrollHeight: 2000,
        virtualItems,
        rowTopOffset: () => null
      })
    ).toEqual({ slotIndex: 7, messageId: 'a3' })

    // Empty virtualItems and no DOM measurements fall back to last for previous and first for next.
    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'previous',
        scrollTop: 200,
        clientHeight: 400,
        scrollHeight: 2000,
        virtualItems: [],
        rowTopOffset: () => null
      })
    ).toEqual({ slotIndex: 7, messageId: 'a3' })

    expect(
      resolveAssistantResponseJumpTarget({
        targets,
        direction: 'next',
        scrollTop: 200,
        clientHeight: 400,
        scrollHeight: 2000,
        virtualItems: [],
        rowTopOffset: () => null
      })
    ).toEqual({ slotIndex: 1, messageId: 'a1' })
  })

  it('supports rapid consecutive stepping via activeJumpMessageId while a jump is landing', () => {
    const base = {
      targets,
      scrollTop: 1200,
      clientHeight: 400,
      scrollHeight: 1600,
      virtualItems: [],
      rowTopOffset: () => null
    }

    expect(
      resolveAssistantResponseJumpTarget({
        ...base,
        direction: 'previous',
        activeJumpMessageId: 'a2'
      })
    ).toEqual({ slotIndex: 1, messageId: 'a1' })

    expect(
      resolveAssistantResponseJumpTarget({
        ...base,
        direction: 'next',
        activeJumpMessageId: 'a2'
      })
    ).toEqual({ slotIndex: 7, messageId: 'a3' })

    expect(
      resolveAssistantResponseJumpTarget({
        ...base,
        direction: 'previous',
        activeJumpMessageId: 'a1'
      })
    ).toBeNull()

    expect(
      resolveAssistantResponseJumpTarget({
        ...base,
        direction: 'next',
        activeJumpMessageId: 'a3'
      })
    ).toBeNull()
  })
})
