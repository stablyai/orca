import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONTINUE_OPENING } from '#shared/agent-session/conversation-context/agent-session-continuation-source-title'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { readClaudeOwnTitle } from '../../claude/transcripts/claude-own-title'
import { applyAgentSessionRecordCommand } from '../../runtime/agent-session/records/agent-session-record-command'
import { setAgentSessionRecordConversationName } from '../../runtime/agent-session/records/agent-session-record-conversation-name'
import { createStructuredChatNamingHandler } from '../structured-chat-naming'
import { createStructuredChatProviderNamer } from './structured-chat-provider-name'

const FIRST_MESSAGE = 'https://example.com/issues/12 please look at this login bug'
const FIRST_MESSAGE_NAME = 'https://example.com/issues/12 please look at…'
const TITLE = { type: 'ai-title', aiTitle: 'Login redirect loop', sessionId: 'claude-1' }
const NOW = Date.parse('2026-12-28T00:00:00Z')
const REPLY = { type: 'assistant', message: { content: 'x'.repeat(1000) } }

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'claude-own-title-'))
})
afterEach(() => rm(home, { recursive: true, force: true }))

async function transcript(rows: unknown[]) {
  const file = join(home, 'projects', '-repo', 'claude-1.jsonl')
  await mkdir(join(home, 'projects', '-repo'), { recursive: true })
  await writeFile(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
  return {
    file,
    session: {
      providerSessionId: 'claude-1',
      initialization: { claudeConfigDir: home, cwd: '/repo' }
    }
  }
}

const writtenTitle = async () => (await transcript([TITLE])).session

function chat(
  readOwnTitle: () => Promise<string | null>,
  saved: Partial<AgentSessionRecord> = {},
  overrides: Partial<Parameters<typeof createStructuredChatProviderNamer>[0]> = {}
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the namer reads only these fields.
  let record = {
    sessionId: 'chat-1',
    provider: 'claude',
    location: { workspaceId: 'w', executionHostId: 'local', wslDistro: null },
    conversationName: FIRST_MESSAGE_NAME,
    createdAt: NOW,
    updatedAt: 1,
    ...saved
  } as AgentSessionRecord
  let transcriptReads = 0
  const namer = createStructuredChatProviderNamer(
    {
      getStore: () => ({
        getRecord: () => record,
        compareAndSetConversationName: async (_id, name, expected) => {
          if (expected !== undefined && (record.conversationName ?? null) !== expected) {
            return null
          }
          record = setAgentSessionRecordConversationName(record, name, 2)
          return record
        },
        setUserConversationName: async () => ({ record, applied: false, changed: false })
      }),
      getSettings: () => ({ nativeChatAutoName: true }),
      now: () => NOW,
      workerTaskTitle: () => null,
      readJournalFirstPrompt: async () => FIRST_MESSAGE,
      readOwnTitle: () => {
        transcriptReads += 1
        return readOwnTitle()
      },
      ...overrides
    },
    () => {},
    () => {}
  )
  return {
    endTurn: () => namer.adoptOwnTitle(record),
    rename: (name: string) => {
      record = { ...record, conversationName: name, conversationNameSource: 'user' }
    },
    name: () => record.conversationName,
    transcriptReads: () => transcriptReads
  }
}

it("takes Claude's own title once, in place of the first message", async () => {
  const session = await writtenTitle()
  const named = chat(() => readClaudeOwnTitle(session))
  await named.endTurn()
  expect(named.name()).toBe('Login redirect loop')

  await named.endTurn()
  expect(named.transcriptReads()).toBe(1)
})

it("takes Claude's own title in place of Orca's hand-off opening, but not a clipped opening", async () => {
  const opening = 'Continue work from the prior Orca session using…'
  const handedOff = (title: string) =>
    chat(
      async () => title,
      { conversationName: opening },
      { readJournalFirstPrompt: async () => CONTINUE_OPENING }
    )
  const named = handedOff('Login redirect loop')
  await named.endTurn()
  expect(named.name()).toBe('Login redirect loop')

  const clipped = handedOff('Continue work from the prior Orca session…')
  await clipped.endTurn()
  expect(clipped.name()).toBe(opening)
})

it('keeps the first-message name of a chat more than a day old', async () => {
  const session = await writtenTitle()
  const named = chat(() => readClaudeOwnTitle(session), {
    createdAt: NOW - 25 * 60 * 60 * 1000
  })
  await named.endTurn()
  expect(named.name()).toBe(FIRST_MESSAGE_NAME)
})

it.each<[string, Partial<AgentSessionRecord>, Parameters<typeof chat>[2]]>([
  ['a name the user gave', { conversationNameSource: 'user' }, {}],
  ['a name that is not the first message', { conversationName: 'Regenerated name' }, {}],
  ['a bot home', {}, { isBotHomeChat: () => true }],
  ['a worker', {}, { isWorkerChat: () => true }],
  ['naming turned off', {}, { getSettings: () => ({ nativeChatAutoName: false }) }]
])('keeps %s', async (_case, saved, overrides) => {
  const session = await writtenTitle()
  const kept = chat(() => readClaudeOwnTitle(session), saved, overrides)
  const before = kept.name()
  await kept.endTurn()
  expect(kept.name()).toBe(before)
})

it('keeps a rename made while the title is read', async () => {
  const renamed = chat(async () => {
    renamed.rename('Mine')
    return 'Login redirect loop'
  })
  await renamed.endTurn()
  expect(renamed.name()).toBe('Mine')
})

it('finds the newest title at either end of a long transcript, past a cut last line', async () => {
  const replies = Array.from({ length: 300 }, () => REPLY)
  const { file, session } = await transcript([TITLE, ...replies])
  expect(await readClaudeOwnTitle(session)).toBe('Login redirect loop')

  await appendFile(
    file,
    `${JSON.stringify({ ...TITLE, aiTitle: 'Newer' })}\n{"type":"ai-title","aiT`
  )
  expect(await readClaudeOwnTitle(session)).toBe('Newer')
})

it('regenerates a user-named chat and clears user provenance, unless the user renames it again mid-flight', async () => {
  const makeRecord = (saved: Partial<AgentSessionRecord>): AgentSessionRecord =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these fields.
    ({
      sessionId: 'chat-regen',
      provider: 'claude',
      location: { workspaceId: 'w', executionHostId: 'local', wslDistro: null },
      conversationName: 'Manual title',
      conversationNameSource: 'user',
      createdAt: NOW,
      updatedAt: 1,
      ...saved
    }) as AgentSessionRecord

  let record = makeRecord({})
  let resolveGenerate: ((value: { name: string }) => void) | null = null
  const naming = createStructuredChatNamingHandler({
    getStore: () => ({
      getRecord: (id) => (id === record.sessionId ? record : null),
      compareAndSetConversationName: async (_id, name, expected, contextId = null, options) => {
        const applied = applyAgentSessionRecordCommand(record, {
          kind: 'name-if-current',
          name,
          expected,
          contextId,
          allowUserSource: options?.allowUserSource,
          now: 2
        })
        record = applied.record
        return applied.result !== null && 'sessionId' in applied.result ? applied.result : null
      },
      setUserConversationName: async (_id, name, write, expectation) => {
        const applied = applyAgentSessionRecordCommand(record, {
          kind: 'user-name',
          name,
          write,
          now: 3,
          expectation
        })
        record = applied.record
        if (applied.result !== null && 'applied' in applied.result) {
          return applied.result
        }
        throw new Error('Unexpected user-name command result')
      }
    }),
    getSettings: () => ({ nativeChatAutoName: false }),
    readFirstPrompt: async () => FIRST_MESSAGE,
    readJournalFirstPrompt: async () => FIRST_MESSAGE,
    workerTaskTitle: () => null,
    isBotHomeChat: (r) => r.sessionId === 'home',
    canGenerate: (r) => r.provider !== 'cursor',
    generate: () =>
      new Promise((resolve) => {
        resolveGenerate = resolve
      }),
    onNamed: () => {},
    logger: { warn: () => {}, error: () => {} }
  })

  expect(naming.regenerate('chat-regen')).toBe(true)
  await vi.waitFor(() => expect(resolveGenerate).not.toBeNull())
  resolveGenerate!({ name: 'Login redirect loop' })
  await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
  expect(record.conversationName).toBe('Login redirect loop')
  expect(record.conversationNameSource).toBeUndefined()

  // A concurrent A -> B -> A user rename while regeneration is in flight still preserves user provenance.
  record = makeRecord({ conversationName: 'Manual v1', conversationNameSource: 'user' })
  resolveGenerate = null
  expect(naming.regenerate('chat-regen')).toBe(true)
  await vi.waitFor(() => expect(resolveGenerate).not.toBeNull())
  await naming.setUserName('chat-regen', 'Manual v2', 'rename')
  await naming.setUserName('chat-regen', 'Manual v1', 'rename')
  resolveGenerate!({ name: 'Stale generated title' })
  await vi.waitFor(() => expect(naming.activeSessionIds()).toEqual([]))
  expect(record.conversationName).toBe('Manual v1')
  expect(record.conversationNameSource).toBe('user')

  // Bot Home, named empty chats, and unsupported naming configs are refused synchronously.
  record = makeRecord({ sessionId: 'home' })
  expect(naming.regenerate('home')).toBe(false)
  record = makeRecord({
    sessionId: 'chat-regen',
    conversationName: 'Renamed before first message',
    conversationNameSource: 'user',
    providerHandleChain: []
  })
  expect(naming.regenerate('chat-regen')).toBe(false)
  record = makeRecord({ sessionId: 'chat-regen', provider: 'cursor' })
  expect(naming.regenerate('chat-regen')).toBe(false)
})
