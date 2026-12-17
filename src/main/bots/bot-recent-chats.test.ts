import { describe, expect, it, vi } from 'vitest'

vi.mock('../runtime/rpc/methods/bots-chats', () => ({ readBotChats: vi.fn() }))
vi.mock('./bot-chat-tree-host', () => ({ readSharedBotChatTreeParts: vi.fn() }))

import { idleHomeRow } from '../../shared/bots/bot-chat-tree-homes'
import { buildBotChatTree } from '../../shared/bots/bot-chat-tree-model'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotChats } from '../runtime/rpc/methods/bots-chats'
import { readSharedBotChatTreeParts } from './bot-chat-tree-host'
import { makeTestBot } from './bot.test-fixture'
import { readBotRecentChats, botRecentChatsSection, type BotRecentChat } from './bot-recent-chats'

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
})

describe('readBotRecentChats', () => {
  const bot = makeTestBot()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the only runtime access outside the two read stubs is the bot lookup.
  const runtime = { bots: { list: () => [bot] } } as unknown as OrcaRuntimeService
  const row = { ...chat('Updated'), lastAsked: null, home: true, closed: false }
  const read = (self = false) => {
    vi.mocked(readBotChats).mockResolvedValueOnce([{ ...row, self }])
    return readBotRecentChats(runtime, bot.id, 'other', 'claude', now)
  }
  const chats = [idleHomeRow(row.id)]
  const parts = { workerChats: [], rootOf: (id: string) => id }

  it('distinguishes a failed worker read from recovery with no workers or no chats', async () => {
    vi.mocked(readSharedBotChatTreeParts)
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({
        ...parts,
        placed: [],
        tree: buildBotChatTree({ chats, placed: [], workers: new Map() })
      })
    const partial = await read()
    const recovered = await read()
    expect(partial?.text).toContain('Updated')
    expect(recovered?.text).toContain('Updated')
    expect(partial?.key).not.toBe(recovered?.key)
    expect(await read(true)).toBeNull()
  })

  it('keeps independent worker renames when local dispatch records are unreadable', async () => {
    const withWorker = (title: string, settled: boolean) => {
      const dispatch = {
        id: 'local',
        chatId: row.id,
        settled,
        failed: false,
        at: now,
        worktreeId: null,
        title: 'Unchecked'
      }
      const placed = [{ chatId: row.id, dispatch }]
      const worker = { key: 'peer', title, state: 'running' as const, startedAt: now }
      const tree = buildBotChatTree({
        chats,
        placed,
        workers: new Map(),
        extras: [{ settled: false, at: now, worker }]
      })
      vi.mocked(readSharedBotChatTreeParts).mockResolvedValueOnce({
        ...parts,
        tree,
        placed,
        unreadWorkerIds: new Set(['local'])
      })
      return read()
    }
    const prior = await withWorker('Build', true)
    const renamed = await withWorker('Deploy', true)
    expect(renamed?.key).not.toBe(prior?.key)
    expect(renamed?.text).toContain('Deploy')
    expect(renamed?.text).not.toContain('unavailable')
    const partial = await withWorker('Deploy', false)
    expect(partial?.text).toContain('Deploy')
    expect(partial?.text).not.toContain('Unchecked')
    expect(partial?.key).not.toBe(renamed?.key)
  })
})
