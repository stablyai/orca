import { describe, expect, it, vi } from 'vitest'

vi.mock('../runtime/rpc/methods/bots-chats', () => ({ readBotChats: vi.fn() }))
vi.mock('./bot-chat-tree-host', () => ({ readSharedBotChatTree: vi.fn() }))

import { botRecentChatsSection, type BotRecentChat } from './bot-recent-chats'

const now = 1_000_000_000
const chat = (lastSaid: string | null): BotRecentChat => ({
  id: 'chat-1',
  title: 'Triage',
  lastActivityAt: now,
  lastSaid,
  workers: [],
  self: false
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

  it('derives its key from rendered fields so invisible truncation or quiet-marker changes keep the same key', () => {
    const prefix = 'A'.repeat(160)
    const truncatedA = botRecentChatsSection('Bot', [chat(`${prefix} tail-one`)], now)
    const truncatedB = botRecentChatsSection('Bot', [chat(`${prefix} tail-two`)], now)
    expect(truncatedA?.text).toBe(truncatedB?.text)
    expect(truncatedA?.key).toBe(truncatedB?.key)

    const quietA = botRecentChatsSection('Bot', [chat('NO_REPLY')], now)
    const quietB = botRecentChatsSection('Bot', [chat('NO_REPLY\n')], now)
    expect(quietA?.text).toBe(quietB?.text)
    expect(quietA?.key).toBe(quietB?.key)

    const changed = botRecentChatsSection('Bot', [chat('Shipped the patch.')], now)
    expect(changed?.key).not.toBe(quietA?.key)
    expect(changed?.key).not.toBe(truncatedA?.key)
  })
})
