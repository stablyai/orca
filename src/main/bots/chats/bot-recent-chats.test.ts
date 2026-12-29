import { describe, expect, it, vi } from 'vitest'

vi.mock('../../runtime/rpc/methods/bots/chats/chat-list', () => ({ readBotChats: vi.fn() }))
vi.mock('../chat-tree/bot-chat-tree-host', () => ({ readSharedBotChatTreeParts: vi.fn() }))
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
  it('keeps an older chat past ten quiet runs, whatever they said before a tool call', () => {
    const other = { ...chat('Review ready'), lastActivityAt: now - 1000 }
    const runs = Array.from({ length: 10 }, (_, i) => ({
      ...chat("I'll check the disk usage."),
      id: `run-${i}`
    }))
    const quiet = new Set(runs.map((run) => run.id))
    expect(visibleBotRecentChats([...runs, other], now, quiet)).toEqual([other])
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
