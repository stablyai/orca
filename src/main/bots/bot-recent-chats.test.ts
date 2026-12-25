import { describe, expect, it, vi } from 'vitest'

vi.mock('../runtime/rpc/methods/bots-chats', () => ({ readBotChats: vi.fn() }))
vi.mock('./chat-tree/bot-chat-tree-host', () => ({ readSharedBotChatTreeParts: vi.fn() }))
import {
  botRecentChatsSection,
  visibleBotRecentChats,
  type BotRecentChat
} from './bot-recent-chats'

const now = 1_000_000_000
const chat = (lastSaid: string | null): BotRecentChat => ({
  id: 'chat-1',
  title: 'Triage',
  lastActivityAt: now,
  lastSaid,
  workers: [],
  self: false
})

describe('visibleBotRecentChats', () => {
  const idle = { origin: 'automation', live: 'idle', runningTotal: 0, failedTotal: 0 } as const
  const ended = { state: 'settled', outcome: 'success', at: now } as const

  it.each([null, 'NO_REPLY'])(
    'keeps an older chat past ten quiet runs (saved reply %s)',
    (said) => {
      const other = { ...chat('Review ready'), lastActivityAt: now - 1000 }
      const runs = Array.from({ length: 10 }, (_, i) => ({
        ...chat(said),
        id: `run-${i}`,
        lastTurn: ended
      }))
      const tree = new Map(runs.map((run) => [run.id, idle]))
      expect(visibleBotRecentChats([...runs, other], now, tree)).toEqual([other])
    }
  )

  it('keeps every run that is not known to have ended well and quietly', () => {
    const quiet = { ...chat(null), lastTurn: ended }
    const rows: BotRecentChat[] = [
      { ...quiet, id: 'side' },
      { ...quiet, id: 'unknown' },
      { ...quiet, id: 'busy' },
      { ...quiet, id: 'waiting' },
      { ...quiet, id: 'worker' },
      { ...quiet, id: 'failed-worker' },
      { ...quiet, id: 'report', lastSaid: 'Disk full' },
      { ...quiet, id: 'unanswered', lastTurn: { state: 'open', at: now } },
      { ...quiet, id: 'failed', lastTurn: { ...ended, outcome: 'failure' } },
      { ...quiet, id: 'no-turn', lastTurn: undefined }
    ]
    const tree = new Map([
      ['side', { ...idle, origin: 'side' as const }],
      ['busy', { ...idle, live: 'replying' as const }],
      ['waiting', { ...idle, live: 'needs-you' as const }],
      ['worker', { ...idle, runningTotal: 1 }],
      ['failed-worker', { ...idle, failedTotal: 1 }],
      ['report', idle],
      ['unanswered', idle],
      ['failed', idle],
      ['no-turn', idle]
    ])
    expect(visibleBotRecentChats(rows, now, tree)).toEqual(rows)
  })
})

describe('botRecentChatsSection', () => {
  it('quotes dollar signs reversibly in every Codex reference field', () => {
    const recent = {
      ...chat('지난 대화의 $sample-note'),
      title: '예시 "$sample-title"',
      workers: ['예시 \\$sample-worker']
    }
    const other = { ...chat(null), id: 'chat-2', title: '예시 $sample-second' }
    const chats = [recent, other]
    const codex = botRecentChatsSection('Bot', chats, now, 'codex')!.text
    const claude = botRecentChatsSection('Bot', chats, now, 'claude')!.text

    expect(codex).not.toContain('$sample-')
    expect(codex.replaceAll('\\u0024', '$')).toBe(claude)
    for (const value of [
      recent.title,
      other.title,
      '지난 대화의 $sample-note',
      ...recent.workers
    ]) {
      expect(claude).toContain(JSON.stringify(value))
    }
  })
})
