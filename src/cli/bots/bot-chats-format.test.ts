import { expect, it, vi } from 'vitest'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeClient } from '../runtime/client'
import { printHelp } from '../discovery/help'
import { BOT_COMMAND_SPECS } from '../specs/bot'
import { BOT_HANDLERS } from './bot'
import { botChatsMetadata, formatBotChatsCompact } from './bot-chats-format'

const NOW = 1_700_000_000_000

function chat(overrides: Partial<BotChatRow> = {}): BotChatRow {
  return {
    id: 'c1',
    title: 'Task chat',
    lastActivityAt: NOW - 5 * 60_000,
    lastAsked: 'Who is on call?',
    lastSaid: 'I am.',
    home: false,
    self: false,
    closed: false,
    ...overrides
  }
}

it('says when a bot has no chat that takes mail', () => {
  expect(formatBotChatsCompact({ bot: 'ranger', chats: [] }, NOW)).toBe(
    'ranger has no chat that takes mail.'
  )
})

it('marks the Home chat and the chat asking for the list', () => {
  const text = formatBotChatsCompact(
    {
      bot: 'ranger',
      chats: [
        chat({ id: 'home', title: 'Home', home: true }),
        chat({ id: 'self', title: 'Build chat', self: true })
      ]
    },
    NOW
  )
  expect(text.split('\n')).toEqual([
    'chat:home  Home Chat  active 5m ago  <- usual destination for --to bot:ranger',
    'chat:self  "Build chat"  active 5m ago  (this chat)'
  ])
})

it('does not point a closed Home chat out as the usual destination', () => {
  const text = formatBotChatsCompact(
    { bot: 'ranger', chats: [chat({ id: 'old', title: null, home: true, closed: true })] },
    NOW
  )
  expect(text).toContain('earlier chat, closed (takes no mail)')
  expect(text).not.toContain('usual destination')
})

it('omits activity when a chat has no last activity time', () => {
  const text = formatBotChatsCompact(
    { bot: 'ranger', chats: [chat({ id: 'quiet', lastActivityAt: 0 })] },
    NOW
  )
  expect(text).not.toContain('active')
})

it('projects only the compact fields, keeping optional ones only when present', () => {
  const projected = botChatsMetadata({
    bot: 'ranger',
    chats: [
      chat({ id: 'plain' }),
      chat({
        id: 'closed',
        home: true,
        homeOf: { accountId: 'acct-2' },
        closed: true,
        reason: 'ended'
      })
    ]
  })
  expect(projected).toEqual({
    bot: 'ranger',
    chats: [
      {
        id: 'plain',
        title: 'Task chat',
        lastActivityAt: NOW - 5 * 60_000,
        home: false,
        self: false,
        closed: false
      },
      {
        id: 'closed',
        title: 'Task chat',
        lastActivityAt: NOW - 5 * 60_000,
        home: true,
        homeOf: { accountId: 'acct-2' },
        self: false,
        closed: true,
        reason: 'ended'
      }
    ]
  })
  for (const row of projected.chats) {
    expect(row).not.toHaveProperty('lastAsked')
    expect(row).not.toHaveProperty('lastSaid')
  }
  expect(projected.chats[0]).not.toHaveProperty('homeOf')
  expect(projected.chats[0]).not.toHaveProperty('reason')
  expect(projected.chats[1]).toHaveProperty('homeOf', { accountId: 'acct-2' })
  expect(projected.chats[1]).toHaveProperty('reason', 'ended')
})

it('keeps the JSON response envelope for --compact --json', async () => {
  const response: RuntimeRpcSuccess<RpcResultByMethod['bots.chats']> = {
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'runtime-1' },
    result: { bot: 'ranger', chats: [chat()] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call here
  const client = { call: vi.fn(async () => response) } as unknown as RuntimeClient
  const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await BOT_HANDLERS['bot chats']!({
      flags: new Map([['compact', true]]),
      client,
      cwd: '/',
      json: true
    })
    const output = JSON.parse(String(printed.mock.calls[0]![0]))
    expect(output).toEqual({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'runtime-1' },
      result: {
        bot: 'ranger',
        chats: [
          {
            id: 'c1',
            title: 'Task chat',
            lastActivityAt: NOW - 5 * 60_000,
            home: false,
            self: false,
            closed: false
          }
        ]
      }
    })
  } finally {
    printed.mockRestore()
  }
})

it('keeps the last exchange by default without --compact', async () => {
  const response: RuntimeRpcSuccess<RpcResultByMethod['bots.chats']> = {
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'runtime-1' },
    result: { bot: 'ranger', chats: [chat()] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call here
  const client = { call: vi.fn(async () => response) } as unknown as RuntimeClient
  const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await BOT_HANDLERS['bot chats']!({
      flags: new Map(),
      client,
      cwd: '/',
      json: false
    })
    const output = String(printed.mock.calls[0]![0])
    expect(output).toContain('  last asked: Who is on call?')
    expect(output).toContain('  last said:  I am.')
  } finally {
    printed.mockRestore()
  }
})

it('describes --compact in bot chats help', () => {
  const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    printHelp(BOT_COMMAND_SPECS, ['bot', 'chats'])
    expect(String(printed.mock.calls[0]![0])).toContain(
      '--compact              One line per chat, without the last exchange'
    )
  } finally {
    printed.mockRestore()
  }
})
