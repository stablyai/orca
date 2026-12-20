import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { LOOK_FAILURES_TO_TURN_OFF } from './bot-look-around-failures'
import { createBotMemoryRecord } from './bot-memory-record'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { TIDY_UP_FAILURES, tidyUpState } from './bot-memory-tidy-up'
import type { BotTurnEnd } from './bot-run-turn-watch'
import { EMPTY_BOT_LOOK, type BotLookState } from './bot-look-around-state'
import type { TidyUpFiles } from './bot-memory-ops-pilot'

const NIGHT = new Date(2026, 10, 29, 6, 30).getTime()
const VALID_DRAFT_REPLY = 'BEGIN MEMORY.md\n- 2026-11-29 remember this\nEND MEMORY.md'
const TOPIC_DRAFT_REPLY = [
  'BEGIN memory/topic.md',
  '# Topic',
  '- 2026-11-29 file this',
  'END memory/topic.md',
  'BEGIN MEMORY.md',
  '- 2026-11-29 keep this',
  'END MEMORY.md'
].join('\n')

const unused = async (): Promise<never> => {
  throw new Error('not used here')
}

function files(readText: TidyUpFiles['readText']): TidyUpFiles {
  return {
    readText,
    statFile: async () => null,
    writeText: unused,
    replaceText: unused,
    makeDirectory: unused
  }
}

function rig(count: number) {
  const bots = Array.from({ length: count }, (_, index): Bot => ({
    id: `bot-${index}`,
    name: `Bot ${index}`,
    hostId: 'local',
    folder: `bot-${index}`,
    folderWorkspaceId: `fw-${index}`,
    agent: 'codex',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 0,
    updatedAt: 0
  }))
  const states = new Map<string, BotLookState>()
  const ends = new Map<string, (end: BotTurnEnd) => void>()
  const deps: BotTidyUpRunnerDeps = {
    bots: () => bots,
    store: {
      get: (botId) => states.get(botId) ?? EMPTY_BOT_LOOK,
      update: (botId, change) => {
        const { state, result } = change(states.get(botId) ?? EMPTY_BOT_LOOK)
        states.set(botId, state)
        return result
      }
    },
    newChats: async () => [{ title: null, lines: [{ by: 'owner', text: 'remember this' }] }],
    busy: () => false,
    memory: { change: unused, history: async () => [] },
    fs: files(async () => ''),
    memoryFiles: async () => [],
    homeFolder: (bot) => `/homes/${bot.id}`,
    sessions: {
      startConversation: async (_bot, input) => {
        input.beforeDelivery?.()
        return { sessionId: input.sessionId!, clientMessageId: 'm', fingerprint: 'f' }
      },
      release: async () => {}
    },
    watchTurns: async () => ({
      next: (send) =>
        new Promise<BotTurnEnd>((resolve) => ends.set(send.sessionId, (end) => resolve(end))),
      dispose: () => {}
    }),
    stopTurn: async () => ({ outcome: 'accepted' }),
    turnRunning: () => false,
    noteTidied: () => {},
    turnOff: async () => {},
    power: {
      settled: () => true,
      checkFullWake: async () => true,
      suspends: () => 0,
      epoch: () => 0,
      awakeNow: () => 0,
      wallNow: () => 0,
      holdAwake: () => () => {}
    },
    now: () => NIGHT
  }
  return { bots, states, ends, deps }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('stops reading the bot home when native memory turns off after MEMORY.md', async () => {
  const { bots, states, deps } = rig(1)
  const reads: string[] = []
  let statCalls = 0
  deps.fs = {
    ...files(async (path) => {
      reads.push(path)
      bots[0]!.nativeMemory = { on: false }
      return ''
    }),
    statFile: async (path) => {
      statCalls += 1
      reads.push(path)
      return null
    }
  }
  const memoryFiles: string[] = []
  deps.memoryFiles = async (folder) => {
    memoryFiles.push(folder)
    return []
  }
  const startedBots: string[] = []
  const start = deps.sessions.startConversation
  deps.sessions.startConversation = (bot, input) => (startedBots.push(bot.id), start(bot, input))
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  await settle()
  expect(reads).toEqual(['/homes/bot-0/MEMORY.md'])
  expect(memoryFiles).toEqual([])
  expect(statCalls).toBe(0)
  expect(startedBots).toEqual([])
  expect(tidyUpState(states.get('bot-0') ?? {}).runs).toEqual([])
})

it('keeps a timed-out apply awaiting reconciliation when native memory turns off during the apply', async () => {
  vi.useFakeTimers()
  try {
    const { bots, states, ends, deps } = rig(1)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
    const priorRuns = Array.from({ length: LOOK_FAILURES_TO_TURN_OFF - 1 }, (_, i) => ({
      sessionId: `prior-${i}`,
      startedAt: NIGHT - (i + 2) * 86_400_000,
      endedAt: NIGHT - (i + 2) * 86_400_000 + 1000,
      error: 'failed'
    }))
    states.set('bot-0', { ...EMPTY_BOT_LOOK, tidyUp: { runs: priorRuns } })
    const memoryText = new Map<string, string>([['/homes/bot-0/MEMORY.md', '']])
    let finishReplace: (() => void) | undefined
    const fs: TidyUpFiles = {
      readText: async (path) => memoryText.get(path) ?? '',
      statFile: async () => null,
      writeText: async (path, text) => (memoryText.set(path, text), true),
      replaceText: async (path, _before, after) =>
        new Promise<boolean>((resolve) => {
          finishReplace = () => {
            memoryText.set(path, after)
            resolve(true)
          }
        }),
      makeDirectory: async () => {}
    }
    deps.fs = fs
    deps.memory = createBotMemoryRecord(fs)
    const turnOff = vi.fn(async () => {})
    const notes: number[] = []
    deps.turnOff = turnOff
    deps.noteTidied = (_bot, note) => notes.push(note.changes)
    let sessionId = ''
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => {
      sessionId = input.sessionId!
      return start(bot, input)
    }
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionId)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    await vi.advanceTimersByTimeAsync(0)
    expect(finishReplace).toBeDefined()
    bots[0]!.nativeMemory = { on: false }

    awake = 2 * 60 * 1000
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(tidyUpState(states.get('bot-0') ?? {}).runs.at(-1)?.error).toBeDefined()
    expect(tidyUpState(states.get('bot-0') ?? {}).through).toBeUndefined()
    expect(runner.slots.holds('bot-0')).toBe(true)

    finishReplace?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(turnOff).not.toHaveBeenCalled()
    const after = tidyUpState(states.get('bot-0') ?? {})
    expect(after.through).toBe(NIGHT)
    expect(after.runs.at(-1)?.error).toBeUndefined()
    expect(after.last?.learned).toHaveLength(1)
    expect(notes).toEqual([1])
    expect(runner.slots.holds('bot-0')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('records a failed apply after a topic write when native memory turns off mid-apply', async () => {
  vi.useFakeTimers()
  try {
    const { bots, states, ends, deps } = rig(1)
    const priorRuns = Array.from({ length: LOOK_FAILURES_TO_TURN_OFF - 1 }, (_, i) => ({
      sessionId: `prior-${i}`,
      startedAt: NIGHT - (i + 2) * 86_400_000,
      endedAt: NIGHT - (i + 2) * 86_400_000 + 1000,
      error: 'failed'
    }))
    states.set('bot-0', { ...EMPTY_BOT_LOOK, tidyUp: { runs: priorRuns } })
    const memoryPath = '/homes/bot-0/MEMORY.md'
    const topicPath = '/homes/bot-0/memory/topic.md'
    const memoryText = new Map<string, string>([
      [memoryPath, '- 2026-11-29 keep this\n- 2026-11-29 file this\n']
    ])
    const fs: TidyUpFiles = {
      readText: async (path) => memoryText.get(path) ?? null,
      statFile: async () => null,
      writeText: async (path, text) => {
        memoryText.set(path, text)
        if (path === topicPath) {
          bots[0]!.nativeMemory = { on: false }
        }
        return true
      },
      replaceText: async () => false,
      makeDirectory: async () => {}
    }
    deps.fs = fs
    deps.memory = createBotMemoryRecord(fs)
    let sessionId = ''
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => {
      sessionId = input.sessionId!
      return start(bot, input)
    }
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionId)?.({ outcome: 'success', message: TOPIC_DRAFT_REPLY })
    await vi.advanceTimersByTimeAsync(0)

    expect(memoryText.has(topicPath)).toBe(true)
    const after = tidyUpState(states.get('bot-0') ?? {})
    expect(after.runs.at(-1)?.error).toBe(TIDY_UP_FAILURES.notApplied)
    expect(after.through).toBeUndefined()
    expect(runner.slots.holds('bot-0')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
