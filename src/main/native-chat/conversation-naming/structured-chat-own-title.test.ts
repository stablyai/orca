import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { readClaudeOwnTitle } from '../../claude/transcripts/claude-own-title'
import { publishClaudeConversationTranscript } from '../../claude/transcripts/claude-conversation-transcript-publication'
import { setAgentSessionRecordConversationName } from '../../runtime/agent-session/records/agent-session-record-conversation-name'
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

it('prefers a manual Claude title across transcript windows until cleared', async () => {
  const manual = { type: 'custom-title', sessionId: 'claude-1', customTitle: 'My investigation' }
  const { file, session } = await transcript([
    manual,
    ...Array.from({ length: 150 }, () => REPLY),
    TITLE,
    { ...manual, sessionId: 'claude-2', customTitle: 'Other session' }
  ])
  const named = chat(() => readClaudeOwnTitle(session))
  await named.endTurn()
  expect(named.name()).toBe('My investigation')

  await appendFile(file, `${JSON.stringify({ ...manual, customTitle: ' ' })}\n`)
  expect(await readClaudeOwnTitle(session)).toBe('Login redirect loop')
})

it('ignores copy titles on rewind and fork but accepts a later manual rename', async () => {
  const timestamp = '2026-12-28T00:00:00.000Z'
  const copied = {
    type: 'user',
    sessionId: 'claude-1',
    forkedFrom: { sessionId: 'source', messageUuid: 'original' },
    timestamp
  }
  const title = { type: 'custom-title', sessionId: 'claude-1', customTitle: 'first message (fork)' }
  const { file, session } = await transcript([copied, { ...title, timestamp }])
  expect(await readClaudeOwnTitle(session)).toBeNull()

  await appendFile(file, `${JSON.stringify(TITLE)}\n`)
  expect(await readClaudeOwnTitle(session)).toBe('Login redirect loop')
  await appendFile(file, `${JSON.stringify({ ...title, customTitle: 'My branch (fork)' })}\n`)
  expect(await readClaudeOwnTitle(session)).toBe('My branch (fork)')
})

it('skips an Orca copy title even when the copied message is outside the read windows', async () => {
  const { file, session } = await transcript([])
  await publishClaudeConversationTranscript(`${file}.tmp`, file, [
    { ...REPLY, forkedFrom: { sessionId: 'source' }, timestamp: new Date(NOW).toISOString() },
    ...Array.from({ length: 150 }, () => REPLY),
    { type: 'custom-title', sessionId: 'claude-1', customTitle: 'Branch' }
  ])
  await appendFile(file, `${JSON.stringify(TITLE)}\n`)
  expect(await readClaudeOwnTitle(session)).toBe('Login redirect loop')
})
