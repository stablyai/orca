import { expect, it, vi } from 'vitest'
import type { BotTurnGiven } from './bot-turn-given'
import type { BotMemoryTopics } from './bot-turn-memory-update'
import { NO_BOT_TURN_LINKED_SKILLS } from './bot-turn-linked-skills'
import { launchBotTurn } from './bot-turn-context-memory'
import { HELD_BOT_RULES } from './bot-turn-rules.test-fixture'

it('does not start reading memory/ topics when native memory turns off during preamble reads', () => {
  const started: [string, string | null][] = []
  const updates: unknown[] = []
  const readTopics = vi.fn(async (): Promise<BotMemoryTopics> => new Map())
  launchBotTurn(
    {
      sessionId: 's1',
      botId: 'bot-1',
      folder: '/home/me/.orca/bots/scout',
      files: { soul: 'Be brief.', memory: 'Remember A' },
      delivered: true,
      orcaRules: HELD_BOT_RULES,
      resumed: false,
      nativeMemoryOn: true
    },
    {
      liveNativeMemoryOn: () => false,
      clearPendingEnds: () => {},
      record: {
        started: (botId, text) => {
          started.push([botId, text])
        },
        version: () => 0
      },
      given: new Map<string, BotTurnGiven>(),
      update: (sessionId, fields) => {
        updates.push([sessionId, fields])
      },
      linkedSkills: NO_BOT_TURN_LINKED_SKILLS,
      readTopics
    }
  )
  expect(started).toEqual([['bot-1', 'Remember A']])
  expect(readTopics).not.toHaveBeenCalled()
  expect(updates).toEqual([])
})

it('drops a memory/ topics read from a launch that was replaced before it resolved', async () => {
  const given = new Map<string, BotTurnGiven>()
  const resolvers: ((topics: BotMemoryTopics) => void)[] = []
  const readTopics = vi.fn(() => new Promise<BotMemoryTopics>((resolve) => resolvers.push(resolve)))
  const deps = {
    liveNativeMemoryOn: () => true,
    clearPendingEnds: () => {},
    record: { started: () => {}, version: () => 0 },
    given,
    update: (sessionId: string, fields: Partial<Omit<BotTurnGiven, 'botId' | 'folder'>>) => {
      const current = given.get(sessionId)
      if (current) {
        given.set(sessionId, { ...current, ...fields })
      }
    },
    linkedSkills: NO_BOT_TURN_LINKED_SKILLS,
    readTopics
  }
  const input = {
    sessionId: 's1',
    botId: 'bot-1',
    folder: '/home/me/.orca/bots/scout',
    files: { soul: 'Be brief.', memory: 'Remember A' },
    delivered: true,
    orcaRules: HELD_BOT_RULES,
    resumed: false,
    nativeMemoryOn: true
  }
  launchBotTurn(input, deps)
  launchBotTurn(input, deps)
  resolvers[0]!(new Map([['stale', { fingerprint: 's', text: 'Stale' }]]))
  await Promise.resolve()
  expect(given.get('s1')?.topics).toBeNull()
  resolvers[1]!(new Map([['fresh', { fingerprint: 'f', text: 'Fresh' }]]))
  await Promise.resolve()
  expect(given.get('s1')?.topics?.get('fresh')?.text).toBe('Fresh')
  expect(given.get('s1')?.topics?.has('stale')).toBe(false)
})
