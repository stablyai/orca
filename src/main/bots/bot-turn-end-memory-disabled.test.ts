import { expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeysPatch } from '../../shared/agent-session/lifecycle/agent-session-record'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { endBotTurnMemory, type BotTurnEndMemory } from './bot-turn-end-memory'
import { launchedBotTurnGiven, type BotTurnGiven } from './bot-turn-given'
import { botTurnFingerprint as fingerprint } from './bot-turn-memory-update'
import { HELD_BOT_RULES } from './bot-turn-rules.test-fixture'
import { FOLDER, SOUL, said } from './bot-memory-provenance.test-fixture'

const row = (itemId: string, sequence: number, body: AgentJournalItemBody) => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: 1,
  body
})

const turnRow = (completedAt: number) => ({
  itemId: 'turn-row',
  revision: 1,
  sequence: 2,
  observedAt: 1,
  body: { kind: 'turn' as const, turnId: 't1', state: 'completed' as const, completedAt }
})

const writeSoulBody = (content: string) => ({
  kind: 'tool-call' as const,
  name: 'Write',
  input: { file_path: SOUL, content },
  state: 'completed' as const
})

const editSoulBody = (oldString: string, newString: string) => ({
  kind: 'tool-call' as const,
  name: 'Edit',
  input: { file_path: SOUL, old_string: oldString, new_string: newString },
  state: 'completed' as const
})

const entry = (overrides: Partial<BotTurnGiven> = {}): BotTurnGiven => ({
  ...launchedBotTurnGiven({
    botId: 'bot-1',
    folder: FOLDER,
    files: { soul: 'Be brief.', memory: '' },
    nativeMemoryOn: true,
    delivered: true,
    memoryRecord: 0,
    skillProjects: null,
    orcaRules: HELD_BOT_RULES,
    prior: undefined,
    resumed: false
  }),
  ...overrides
})

const record: BotTurnEndMemory['record'] = {
  started: () => {},
  version: () => 0,
  changedBesides: () => false,
  removedSince: () => [],
  after: async (_botId, step) => {
    await step(null)
  },
  noted: () => {},
  history: async () => []
}

const fs = () => ({
  readText: vi.fn(async () => null),
  replaceText: vi.fn(async () => true),
  writeText: vi.fn(async () => true)
})

it('settles an active turn when native memory is off', async () => {
  const given = new Map<string, BotTurnGiven>([
    ['s1', entry({ nativeMemoryOn: false, scannedThrough: 7 })]
  ])
  const updates: Partial<BotTurnGiven>[] = []
  const update: BotTurnEndMemory['update'] = (sessionId, fields) => {
    updates.push(fields)
    const current = given.get(sessionId)
    if (current) {
      given.set(sessionId, { ...current, ...fields })
    }
  }
  const files = fs()
  const done = endBotTurnMemory(
    {
      fs: files,
      chats: NO_BOT_CHAT_JOURNAL,
      record,
      given,
      update,
      readTopics: async () => new Map(),
      compactionGeneration: () => 0
    },
    's1',
    't1',
    async () => ({ items: [row('u1', 1, said('hello')), turnRow(100)], openerIds: new Map() })
  )
  await done
  const after = given.get('s1')!
  expect(after.turnActive).toBe(false)
  expect(after.lastTurnCompletedAt).toBe(100)
  expect(after.scannedThrough).toBe(7)
  expect(after.soul).toBe(fingerprint('Be brief.'))
  expect(files.readText).not.toHaveBeenCalled()
  expect(updates.length).toBeGreaterThan(1)
})

it('retains SOUL tracking and settles a queued turn end that became disabled', async () => {
  const given = new Map<string, BotTurnGiven>([['s1', entry({ scannedThrough: 7 })]])
  const update: BotTurnEndMemory['update'] = (sessionId, fields) => {
    const current = given.get(sessionId)
    if (current) {
      given.set(sessionId, { ...current, ...fields })
    }
  }
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const queued: BotTurnEndMemory['record'] = {
    ...record,
    after: async (_botId, step) => {
      await gate
      await step(null)
    }
  }
  let enabled = true
  const files = fs()
  const done = endBotTurnMemory(
    {
      fs: files,
      chats: NO_BOT_CHAT_JOURNAL,
      record: queued,
      given,
      update,
      readTopics: async () => new Map(),
      compactionGeneration: () => 0,
      isNativeMemoryEnabled: () => enabled
    },
    's1',
    't1',
    async () => ({
      items: [
        row('u1', 1, said('edit soul')),
        turnRow(200),
        row('w1', 3, writeSoulBody('Agent version.'))
      ],
      openerIds: new Map()
    })
  )
  enabled = false
  release()
  await done
  const after = given.get('s1')!
  expect(after.soul).toBe(fingerprint('Agent version.'))
  expect(after.turnActive).toBe(false)
  expect(after.lastTurnCompletedAt).toBe(200)
  expect(after.scannedThrough).toBe(7)
  expect(files.readText).not.toHaveBeenCalled()
})

it('invalidates SOUL knowledge after a partial edit while native memory is off', async () => {
  const given = new Map<string, BotTurnGiven>([
    ['s1', entry({ nativeMemoryOn: false, scannedThrough: 7 })]
  ])
  const update: BotTurnEndMemory['update'] = (sessionId, fields) => {
    const current = given.get(sessionId)
    if (current) {
      given.set(sessionId, { ...current, ...fields })
    }
  }
  const files = fs()
  const recorded: AgentSessionBotContextKeysPatch[] = []
  const done = endBotTurnMemory(
    {
      fs: files,
      chats: NO_BOT_CHAT_JOURNAL,
      record,
      given,
      update,
      readTopics: async () => new Map(),
      compactionGeneration: () => 0
    },
    's1',
    't1',
    async () => ({
      items: [
        row('u1', 1, said('edit soul')),
        turnRow(100),
        row('e1', 3, editSoulBody('Be brief.', 'Agent partial'))
      ],
      openerIds: new Map()
    }),
    undefined,
    (keys) => {
      recorded.push(keys)
    }
  )
  await done
  const after = given.get('s1')!
  expect(after.soul).toBeNull()
  expect(after.turnActive).toBe(false)
  expect(after.lastTurnCompletedAt).toBe(100)
  expect(files.readText).not.toHaveBeenCalled()
  expect(recorded).toContainEqual({ soul: null })
})
