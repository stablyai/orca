import { describe, expect, it, vi } from 'vitest'

vi.mock('../runtime/rpc/methods/bots-chats', () => ({ readBotChats: vi.fn() }))
vi.mock('./chat-tree/bot-chat-tree-host', () => ({ readSharedBotChatTreeParts: vi.fn() }))

import { idleHomeRow } from '../../shared/bots/chat-tree/bot-chat-tree-homes'
import { buildBotChatTree } from '../../shared/bots/chat-tree/bot-chat-tree-model'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotChats } from '../runtime/rpc/methods/bots-chats'
import { readSharedBotChatTreeParts } from './chat-tree/bot-chat-tree-host'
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

it('keeps readable chats when worker status is missing and distinguishes recovery', async () => {
  const bot = makeTestBot()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat and tree reads are stubbed at the runtime boundary.
  const runtime = { bots: { list: () => [bot] } } as unknown as OrcaRuntimeService
  const row = { ...chat('Updated'), lastAsked: null, home: true, closed: false }
  const read = () => {
    vi.mocked(readBotChats).mockResolvedValueOnce([row])
    return readBotRecentChats(runtime, bot.id, 'other', 'claude', now)
  }
  const treeRead = vi.mocked(readSharedBotChatTreeParts)
  treeRead.mockRejectedValueOnce(new Error('offline'))
  const offline = await read()
  expect(offline?.text ?? '').toContain('Updated')

  const withWorker = (settled: boolean) => {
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
    const worker = { key: 'peer', title: 'Build', state: 'running' as const, startedAt: now }
    const tree = buildBotChatTree({
      chats: [idleHomeRow(row.id)],
      placed,
      workers: new Map(),
      extras: [{ settled: false, at: now, worker }]
    })
    treeRead.mockResolvedValueOnce({
      tree,
      placed,
      workerChats: [],
      rootOf: (id) => id,
      unreadWorkerIds: new Set(['local'])
    })
    return read()
  }
  const partial = await withWorker(false)
  expect(partial?.text).toContain('Build')
  expect(partial?.text).not.toContain('Unchecked')
  const complete = await withWorker(true)
  expect(complete?.text).toContain('Build')
  expect(complete?.key).not.toBe(partial?.key)
})
