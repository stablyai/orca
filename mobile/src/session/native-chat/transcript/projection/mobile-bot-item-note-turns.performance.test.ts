// STA-32718 (#77690): grouping bot item notes added a full extra row scan on every update
// (including chats with no item notes) and copied all earlier indices on each note in a turn.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { foldBotTurnNotes } from './mobile-bot-item-note-turns'

function userRow(id: string, text: string, timestamp = 1_000): NativeChatMessage {
  return {
    id,
    role: 'user',
    blocks: [{ type: 'text', text }],
    timestamp,
    source: 'transcript'
  }
}

function assistantRow(id: string, text: string, timestamp = 2_000): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp,
    source: 'transcript'
  }
}

function botNoteRow(
  id: string,
  index: number,
  options?: { ownerBotId?: string; run?: boolean }
): NativeChatMessage {
  const entry = {
    uid: `item-${index}`,
    number: index + 1,
    title: `Item ${index + 1}`,
    status: 'working' as const,
    event: 'made' as const
  }
  return {
    id,
    role: 'system',
    blocks: [],
    timestamp: 1_100 + index,
    source: 'transcript',
    botItemNote: {
      noteId: `w${index}`,
      by: 'bot',
      entries: [entry],
      ...(options?.ownerBotId
        ? { owner: { botId: options.ownerBotId, name: options.ownerBotId } }
        : {}),
      ...(options?.run ? { run: [{ noteId: `r${index}`, by: 'bot', entries: [entry] }] } : {})
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('foldBotTurnNotes performance and grouping contracts (STA-32718)', () => {
  it('skips the extra pass over all loaded rows when a chat has no bot item notes', () => {
    let botItemNoteReads = 0
    let roleReads = 0
    const rowCount = 100
    const turnKeys: (string | undefined)[] = []
    const messages: NativeChatMessage[] = []

    for (let i = 0; i < rowCount; i += 1) {
      const turn = `u-${Math.floor(i / 4)}`
      const raw =
        i % 4 === 0
          ? userRow(turn, `Prompt ${i}`, 1_000 + i)
          : assistantRow(`a-${i}`, `Reply ${i}`, 1_000 + i)
      turnKeys.push(turn)
      messages.push(
        new Proxy(raw, {
          get(target, prop, receiver) {
            if (prop === 'botItemNote') {
              botItemNoteReads += 1
            } else if (prop === 'role') {
              roleReads += 1
            }
            return Reflect.get(target, prop, receiver)
          }
        })
      )
    }

    const result = foldBotTurnNotes(messages, turnKeys)

    expect(result).toBe(messages)
    // Before fix: 200 botItemNote reads (shared fold + extra grouping pass) and 100 role reads.
    expect(botItemNoteReads).toBe(100)
    expect(roleReads).toBe(0)
  })

  it('inserts once per group for 100 bot item notes in one turn and updates or reuses the merged row as members change', () => {
    const noteCount = 100
    const baseMessages: NativeChatMessage[] = [userRow('u-0', 'Track 100 items')]
    const baseTurnKeys: (string | undefined)[] = ['u-0']
    for (let i = 0; i < noteCount; i += 1) {
      baseMessages.push(botNoteRow(`note-${i}`, i))
      baseTurnKeys.push('u-0')
    }

    const first = foldBotTurnNotes(
      [...baseMessages, assistantRow('a-stream', 'Token 1', 5_000)],
      [...baseTurnKeys, 'u-0']
    )

    expect(first).toHaveLength(noteCount + 2)
    expect(first[1]!.botItemNote?.entries).toHaveLength(noteCount)
    expect(first[1]!.botItemNote?.entries[0]!.uid).toBe('item-0')
    expect(first[1]!.botItemNote?.entries[99]!.uid).toBe('item-99')
    expect(first[2]!.botItemNote).toBeUndefined()
    expect(first[noteCount]!.botItemNote).toBeUndefined()

    const secondInput = [...baseMessages, assistantRow('a-stream', 'Token 2', 5_001)]
    const secondTurnKeys = [...baseTurnKeys, 'u-0']
    const mapSetSpy = vi.spyOn(Map.prototype, 'set')
    const second = foldBotTurnNotes(secondInput, secondTurnKeys)
    const secondMapSets = mapSetSpy.mock.calls.length
    mapSetSpy.mockRestore()

    // Before fix: 100 Map.set calls per update, copying earlier indices on each note.
    expect(secondMapSets).toBe(1)
    expect(second[1]).toBe(first[1])
    expect(second[2]).toBe(first[2])
    expect(second[noteCount]).toBe(first[noteCount])

    const third = foldBotTurnNotes(
      [...baseMessages, botNoteRow('note-100', 100), assistantRow('a-stream', 'Token 3', 5_002)],
      [...baseTurnKeys, 'u-0', 'u-0']
    )
    expect(third[1]).not.toBe(second[1])
    expect(third[1]!.botItemNote?.entries).toHaveLength(noteCount + 1)
    expect(third[1]!.botItemNote?.entries[100]!.uid).toBe('item-100')
    expect(third[noteCount + 1]!.botItemNote).toBeUndefined()
  })

  it('merges kept bot notes within a turn while keeping person-message segments, distinct owning bots, and runs separate', () => {
    const turn1NoteA = botNoteRow('n1', 0, { ownerBotId: 'bot-a' })
    const turn1NoteB = botNoteRow('n2', 1, { ownerBotId: 'bot-a' })
    const turn1OtherOwner = botNoteRow('n3', 2, { ownerBotId: 'bot-b' })
    const turn1Run = botNoteRow('n4', 3, { ownerBotId: 'bot-a', run: true })
    const nextPerson = userRow('u-2', 'Next turn', 2_000)
    const afterPersonNote = botNoteRow('n5', 4, { ownerBotId: 'bot-a' })

    // Share one turn key across the person message so segment is the sole boundary separating n5.
    const messages = [
      turn1NoteA,
      turn1NoteB,
      turn1OtherOwner,
      turn1Run,
      nextPerson,
      afterPersonNote
    ]
    const turnKeys = ['u-1', 'u-1', 'u-1', 'u-1', 'u-1', 'u-1']

    const result = foldBotTurnNotes(messages, turnKeys)

    expect(result[0]!.botItemNote?.entries.map((entry) => entry.uid)).toEqual(['item-0', 'item-1'])
    expect(result[1]!.botItemNote).toBeUndefined()
    expect(result[2]!.botItemNote?.entries.map((entry) => entry.uid)).toEqual(['item-2'])
    expect(result[3]).toBe(turn1Run)
    expect(result[5]!.botItemNote?.entries.map((entry) => entry.uid)).toEqual(['item-4'])
  })
})
