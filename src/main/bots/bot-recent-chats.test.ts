import type { BotChatTreeChat } from '../../shared/bots/bot-chat-tree'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../runtime/rpc/methods/bots-chats', () => ({ readBotChats: vi.fn() }))
vi.mock('./bot-chat-tree-host', () => ({ readSharedBotChatTree: vi.fn() }))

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

  it('keeps the same context when numbered quiet runs would fill the ten slots', () => {
    const other = { ...chat('Review ready'), lastActivityAt: now - 1000 }
    const runs = Array.from({ length: 10 }, (_, i) => ({
      ...chat('NO_REPLY'),
      id: `run-${i}`,
      title: `Inspection run ${i}`
    }))
    const tree = new Map(runs.map((run) => [run.id, idle]))
    const shown = visibleBotRecentChats([...runs, other], now, tree)
    expect(botRecentChatsSection('Bot', shown, now)).toEqual(
      botRecentChatsSection('Bot', [other], now)
    )
  })

  it('keeps work, unanswered runs, and ordinary chats even with a run-like title', () => {
    const rows = [
      'side',
      'unknown',
      'busy',
      'waiting',
      'worker',
      'failed',
      'report',
      'pending'
    ].map((id) => ({
      ...chat(id === 'report' ? 'Disk full' : id === 'pending' ? null : 'NO_REPLY'),
      id,
      title: 'Inspection run 24'
    }))
    const tree = new Map<
      string,
      Pick<BotChatTreeChat, 'origin' | 'live' | 'runningTotal' | 'failedTotal'>
    >([
      ['side', { ...idle, origin: 'side' }],
      ['busy', { ...idle, live: 'replying' }],
      ['waiting', { ...idle, live: 'needs-you' }],
      ['worker', { ...idle, runningTotal: 1 }],
      ['failed', { ...idle, failedTotal: 1 }],
      ['report', idle],
      ['pending', idle]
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

  it.each(['NO_REPLY', 'NO_REPLYgm\n', '**NO_REPLY**', 'NO_REPLY志'])(
    'shows no last reply for a quiet answer (%j)',
    (said) => {
      const section = botRecentChatsSection('Bot', [chat(said)], now)
      expect(section?.text).not.toContain('last reply')
      expect(section?.text).not.toContain('NO_REPLY')
    }
  )

  it('shows the words of a reply without its marker', () => {
    const section = botRecentChatsSection('Bot', [chat('Merged the fix.\n\nNO_REPLYgm')], now)
    expect(section?.text).toContain('last reply: "Merged the fix."')
    expect(section?.text).not.toContain('NO_REPLY')
  })

  it('keeps a reply that only talks about the marker', () => {
    const said = 'Use NO_REPLY when nothing needs a reply.'
    const section = botRecentChatsSection('Bot', [chat(said)], now)
    expect(section?.text).toContain(`last reply: ${JSON.stringify(said)}`)
  })
})
