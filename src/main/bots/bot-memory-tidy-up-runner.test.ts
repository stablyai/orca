import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import { TIDY_UP_CONCURRENCY } from './bot-tidy-up-slots'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { tidyUpState } from './bot-memory-tidy-up'
import type { BotTurnEnd } from './bot-run-turn-watch'
import { EMPTY_BOT_LOOK, type BotLookState } from './bot-look-around-state'
import type { TidyUpFiles } from './bot-memory-ops-pilot'

const NIGHT = new Date(2026, 10, 29, 6, 30).getTime()

const unused = async (): Promise<never> => {
  throw new Error('not used here')
}

/** A bot home with no pilot marker, its MEMORY.md read by `readText`. */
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
  let live = 0
  let peak = 0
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
        live++
        peak = Math.max(peak, live)
        input.beforeDelivery?.()
        return { sessionId: input.sessionId!, clientMessageId: 'm', fingerprint: 'f' }
      },
      release: async () => {}
    },
    watchTurns: async () => ({
      next: (send) =>
        new Promise<BotTurnEnd>((resolve) =>
          ends.set(send.sessionId, (end) => {
            live--
            resolve(end)
          })
        ),
      dispose: () => {}
    }),
    stopTurn: async () => {},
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
  return { bots, states, ends, deps, peak: () => peak }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('runs a night of due tidy-ups a few at a time, and every one ends (#52673)', async () => {
  const { bots, states, ends, deps, peak } = rig(5)
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  for (let finished = 0; finished < bots.length;) {
    await settle()
    const turns = [...ends.entries()]
    expect(turns.length).toBeLessThanOrEqual(TIDY_UP_CONCURRENCY)
    for (const [sessionId, end] of turns) {
      ends.delete(sessionId)
      end({ outcome: 'failure', message: '' })
      finished++
    }
  }
  await settle()
  expect(peak()).toBe(TIDY_UP_CONCURRENCY)
  for (const bot of bots) {
    const runs = tidyUpState(states.get(bot.id) ?? {}).runs
    expect(runs).toHaveLength(1)
    expect(runs[0].endedAt).toBeDefined()
  }
})

it('moves a waiting run to the front when its bot is told to tidy now, with its new chats', async () => {
  const { states, ends, deps } = rig(5)
  let clock = NIGHT
  deps.now = () => clock
  const prompts: string[] = []
  const start = deps.sessions.startConversation
  deps.sessions.startConversation = (bot, input) => (prompts.push(input.text), start(bot, input))
  const said = ['remember this']
  deps.newChats = async () => [
    { title: null, lines: said.map((text) => ({ by: 'owner' as const, text })) }
  ]
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  await settle()
  const started = (botId: string) => tidyUpState(states.get(botId) ?? {}).runs.length > 0
  expect(['bot-0', 'bot-1', 'bot-2', 'bot-3', 'bot-4'].filter(started)).toEqual(['bot-0', 'bot-1'])
  clock += 60_000
  said.push('my sister is called Ines')
  expect(runner.tidyNow('bot-4')).toEqual({ started: true })
  const [sessionId, end] = [...ends.entries()][0]
  ends.delete(sessionId)
  end({ outcome: 'failure', message: '' })
  await settle()
  await settle()
  expect(started('bot-4')).toBe(true)
  expect(started('bot-2')).toBe(false)
  expect(prompts.at(-1)).toContain('my sister is called Ines')
})

it('ends runs whose reads hang past the limit before their slots go, and they never start late (#52673)', async () => {
  vi.useFakeTimers()
  try {
    const { states, deps, peak } = rig(3)
    let awake = 0
    let holds = 0
    deps.power = { ...deps.power, awakeNow: () => awake, holdAwake: () => (holds++, () => {}) }
    const late: (() => void)[] = []
    const hung = new Set(['/homes/bot-0/MEMORY.md', '/homes/bot-1/MEMORY.md'])
    deps.fs = files((path) =>
      hung.has(path) ? new Promise((resolve) => late.push(() => resolve(''))) : Promise.resolve('')
    )
    const startedBots: string[] = []
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => (startedBots.push(bot.id), start(bot, input))
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(startedBots).toEqual([])
    awake = 11 * 60 * 1000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(startedBots).toEqual(['bot-2'])
    // The cut-off runs ended as timed out, and their reads settling later starts nothing.
    expect(tidyUpState(states.get('bot-0') ?? {}).runs[0]?.endedAt).toBeDefined()
    late.forEach((resolve) => resolve())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(startedBots).toEqual(['bot-2'])
    expect(peak()).toBe(1)
    // Only the run that reached its agent held the host awake.
    expect(holds).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

it('does not start a waited Tidy now when an owner chat began while it read its chats again', async () => {
  const { states, ends, deps } = rig(3)
  let clock = NIGHT
  deps.now = () => clock
  let ownerTurn = false
  deps.busy = () => ownerTurn
  let reads = 0
  deps.newChats = async (bot) => {
    if (bot.id === 'bot-2' && ++reads === 2) {
      ownerTurn = true
    }
    return [{ title: null, lines: [{ by: 'owner', text: 'remember this' }] }]
  }
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  await settle()
  clock += 60_000
  expect(runner.tidyNow('bot-2')).toEqual({ started: true })
  const [sessionId, end] = [...ends.entries()][0]
  ends.delete(sessionId)
  end({ outcome: 'failure', message: '' })
  await settle()
  await settle()
  expect(reads).toBe(2)
  expect(tidyUpState(states.get('bot-2') ?? {}).runs).toEqual([])
})

it('starts no queued run once a headless host begins shutting down (#52673)', async () => {
  // Fresh module instances, so the shutdown state set here never leaks into other tests.
  vi.resetModules()
  try {
    const { markHostShuttingDown } = await import('../startup/quit/host-shutdown-state')
    const { BotTidyUpRunner: Runner } = await import('./bot-memory-tidy-up-runner')
    const { ends, deps } = rig(3)
    const startedBots: string[] = []
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => (startedBots.push(bot.id), start(bot, input))
    const runner = new Runner(deps)
    await runner.tick()
    await settle()
    expect(startedBots).toEqual(['bot-0', 'bot-1'])
    // What orcad's shutdown admission and managed stop set, as Electron's will-quit does.
    markHostShuttingDown()
    for (const [sessionId, end] of ends) {
      ends.delete(sessionId)
      end({ outcome: 'failure', message: '' })
    }
    await settle()
    await settle()
    expect(startedBots).toEqual(['bot-0', 'bot-1'])
    expect(runner.slots.holds('bot-2')).toBe(false)
  } finally {
    vi.resetModules()
  }
})
