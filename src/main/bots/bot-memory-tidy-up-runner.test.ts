import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { LOOK_FAILURES_TO_TURN_OFF } from './bot-look-around-failures'
import { BotLookAroundRunner, LOOK_RUN_LIMIT_MS } from './bot-look-around-runner'
import { createBotMemoryRecord } from './bot-memory-record'
import { UnsettledBotSessions } from './bot-unsettled-sessions'
import { turnOffFailedTidyUp } from './bot-memory-tidy-up-completion'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import { TIDY_UP_CONCURRENCY } from './bot-tidy-up-slots'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import {
  TIDY_UP_FAILURES,
  TIDY_UP_RUN_LIMIT_MS,
  tidyUpOwed,
  tidyUpState
} from './bot-memory-tidy-up'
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

it('starts a promoted tidy-now run even when scheduled tidy-up turns off while it waits', async () => {
  const { bots, states, ends, deps } = rig(3)
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  await settle()
  bots[2]!.tidyUp = { on: false, every: 'night', at: '03:00' }
  expect(runner.tidyNow('bot-2')).toEqual({ started: true })
  expect(runner.slots.waitingNow('bot-2')).toBe(true)
  const [sessionId, end] = [...ends.entries()][0]!
  ends.delete(sessionId)
  end({ outcome: 'failure', message: '' })
  await settle()
  await settle()
  expect(tidyUpState(states.get('bot-2') ?? {}).runs).toHaveLength(1)
})

it('rechecks native memory after waiting for a slot, before reading the bot home', async () => {
  const { bots, states, ends, deps } = rig(3)
  const reads: string[] = []
  const memoryFiles: string[] = []
  deps.fs = files(async (path) => (reads.push(path), ''))
  deps.memoryFiles = async (folder) => (memoryFiles.push(folder), [])
  const startedBots: string[] = []
  const start = deps.sessions.startConversation
  deps.sessions.startConversation = (bot, input) => (startedBots.push(bot.id), start(bot, input))
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  await settle()
  expect(startedBots).toEqual(['bot-0', 'bot-1'])
  bots[2]!.nativeMemory = { on: false }
  const [sessionId, end] = [...ends.entries()][0]!
  ends.delete(sessionId)
  end({ outcome: 'failure', message: '' })
  await settle()
  await settle()
  expect(startedBots).toEqual(['bot-0', 'bot-1'])
  expect(reads.filter((path) => path.startsWith('/homes/bot-2/'))).toEqual([])
  expect(memoryFiles).not.toContain('/homes/bot-2')
  expect(tidyUpState(states.get('bot-2') ?? {}).runs).toEqual([])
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

const VALID_DRAFT_REPLY = 'BEGIN MEMORY.md\n- 2026-11-29 remember this\nEND MEMORY.md'

it('bounds wedged stopUntilIdle runs on refused/unknown Stop so other bots progress while keeping same-bot ownership', async () => {
  vi.useFakeTimers()
  try {
    const { states, ends, deps } = rig(3)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
    const running = new Set<string>()
    const startedBots: string[] = []
    const sessionByBot = new Map<string, string>()
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => {
      startedBots.push(bot.id)
      sessionByBot.set(bot.id, input.sessionId!)
      if (bot.id === 'bot-0' || bot.id === 'bot-1') {
        running.add(input.sessionId!)
      }
      return start(bot, input)
    }
    deps.turnRunning = (sessionId) => running.has(sessionId)
    let stopCalls = 0
    deps.stopTurn = async (sessionId) => {
      stopCalls++
      if (sessionId === sessionByBot.get('bot-0')) {
        return { outcome: 'refused', reason: 'agent_not_reachable' }
      }
      if (sessionId === sessionByBot.get('bot-1')) {
        return { outcome: 'unknown', reason: 'writer_failed' }
      }
      return { outcome: 'accepted' }
    }
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(startedBots).toEqual(['bot-0', 'bot-1'])

    // Past the 10-minute awake turn limit and bounded stop grace window: bot-0 and bot-1 settle
    // as timed out and release host permits so bot-2 runs.
    awake = TIDY_UP_RUN_LIMIT_MS + 1
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(stopCalls).toBeGreaterThanOrEqual(2)
    expect(tidyUpState(states.get('bot-0') ?? {}).runs[0]?.endedAt).toBeDefined()
    expect(tidyUpState(states.get('bot-1') ?? {}).runs[0]?.endedAt).toBeDefined()
    expect(startedBots).toEqual(['bot-0', 'bot-1', 'bot-2'])

    // Finish bot-2 cleanly.
    const bot2Session = sessionByBot.get('bot-2')!
    ends.get(bot2Session)?.({ outcome: 'failure', message: '' })
    await vi.advanceTimersByTimeAsync(0)
    expect(tidyUpState(states.get('bot-2') ?? {}).runs[0]?.endedAt).toBeDefined()

    // Same-bot ownership: while bot-0's wedged session is still running, bot-0 cannot overlap.
    expect(runner.tidyNow('bot-0')).toEqual({ refused: 'busy' })
    // Once the wedged session finally goes idle, bot-0 can run again.
    running.delete(sessionByBot.get('bot-0')!)
    expect(runner.tidyNow('bot-0')).toEqual({ started: true })
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionByBot.get('bot-0')!)?.({ outcome: 'failure', message: '' })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('bounds stalled apply runs, fences late writers, preserves same-bot ownership, and lets other bots progress', async () => {
  vi.useFakeTimers()
  try {
    const { states, ends, deps, peak } = rig(3)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
    const memoryText = new Map<string, string>()
    const writes: string[] = []
    const lateReads: (() => void)[] = []
    let readPhase = true
    const fs: TidyUpFiles = {
      readText: async (path) => {
        if (
          !readPhase &&
          (path === '/homes/bot-0/MEMORY.md' || path === '/homes/bot-1/MEMORY.md')
        ) {
          return new Promise<string | null>((resolve) => lateReads.push(() => resolve('')))
        }
        return memoryText.get(path) ?? ''
      },
      statFile: async () => null,
      writeText: async (path, text) => {
        writes.push(path)
        memoryText.set(path, text)
        return true
      },
      replaceText: async (path, _before, after) => {
        writes.push(path)
        memoryText.set(path, after)
        return true
      },
      makeDirectory: async () => {}
    }
    deps.fs = fs
    deps.memory = createBotMemoryRecord(fs)
    const startedBots: string[] = []
    const sessionByBot = new Map<string, string>()
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => {
      startedBots.push(bot.id)
      sessionByBot.set(bot.id, input.sessionId!)
      return start(bot, input)
    }
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(startedBots).toEqual(['bot-0', 'bot-1'])

    // Both bots finish their LLM turn and enter apply; their MEMORY.md reads inside apply hang.
    readPhase = false
    ends.get(sessionByBot.get('bot-0')!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    ends.get(sessionByBot.get('bot-1')!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    await vi.advanceTimersByTimeAsync(0)
    expect(lateReads).toHaveLength(2)

    // Advance awake time past the apply bound: bot-0 and bot-1 time out and release host permits.
    awake = 2 * 60 * 1000
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(tidyUpState(states.get('bot-0') ?? {}).runs[0]?.endedAt).toBeDefined()
    expect(tidyUpState(states.get('bot-1') ?? {}).runs[0]?.endedAt).toBeDefined()
    expect(startedBots).toEqual(['bot-0', 'bot-1', 'bot-2'])

    // Same-bot ownership: while bot-0's timed-out apply is still pending, bot-0 cannot start again.
    expect(runner.tidyNow('bot-0')).toEqual({ refused: 'running' })

    // Bot-2 completes and writes its own MEMORY.md cleanly.
    ends.get(sessionByBot.get('bot-2')!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['/homes/bot-2/MEMORY.md'])

    // Late callbacks for bot-0 and bot-1 now resolve: fenced, so neither writes MEMORY.md,
    // and once settled bot-0 is unblocked and peak concurrency never exceeded TIDY_UP_CONCURRENCY.
    readPhase = true
    lateReads.forEach((resolve) => resolve())
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual(['/homes/bot-2/MEMORY.md'])
    expect(runner.slots.holds('bot-0')).toBe(false)
    expect(runner.tidyNow('bot-0')).toEqual({ started: true })
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionByBot.get('bot-0')!)?.({ outcome: 'failure', message: '' })
    await vi.advanceTimersByTimeAsync(0)
    expect(peak()).toBeLessThanOrEqual(TIDY_UP_CONCURRENCY)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps applied memory and the watermark when the History read stalls', async () => {
  vi.useFakeTimers()
  try {
    const { states, ends, deps } = rig(3)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
    const memoryText = new Map<string, string>()
    const fs: TidyUpFiles = {
      readText: async (path) => memoryText.get(path) ?? '',
      statFile: async () => null,
      writeText: async (path, text) => (memoryText.set(path, text), true),
      replaceText: async (path, _before, after) => (memoryText.set(path, after), true),
      makeDirectory: async () => {}
    }
    deps.fs = fs
    const record = createBotMemoryRecord(fs)
    deps.memory = {
      change: record.change,
      history: (botId) => (botId === 'bot-0' ? new Promise(() => {}) : record.history(botId))
    }
    const sessionByBot = new Map<string, string>()
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => {
      sessionByBot.set(bot.id, input.sessionId!)
      return start(bot, input)
    }
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionByBot.get('bot-0')!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    ends.get(sessionByBot.get('bot-1')!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    await vi.advanceTimersByTimeAsync(0)

    awake = 2 * 60 * 1000
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    // Bot-0's applied memory and watermark are kept despite hung history; bot-2 ran.
    expect(tidyUpState(states.get('bot-0') ?? {}).through).toBeDefined()
    expect(tidyUpState(states.get('bot-0') ?? {}).runs[0]?.endedAt).toBeDefined()
    expect(sessionByBot.has('bot-2')).toBe(true)
    ends.get(sessionByBot.get('bot-2')!)?.({ outcome: 'failure', message: '' })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('preserves Look around same-bot turn ownership when stopUntilIdle times out', async () => {
  vi.useFakeTimers()
  try {
    const { bots, states, ends, deps } = rig(1)
    bots[0].lookAround = { on: true, every: 'every-2h', weekdaysOnly: false, focus: '' }
    let awake = 0
    const running = new Set<string>()
    const startedSessions: string[] = []
    const released: string[] = []
    deps.unsettled = new UnsettledBotSessions()
    deps.turnRunning = (sessionId) => running.has(sessionId)
    const tidy = new BotTidyUpRunner(deps)
    const stop = vi.fn(async () => ({ outcome: 'refused', reason: 'agent_not_reachable' }) as const)
    const runner = new BotLookAroundRunner({
      unsettled: deps.unsettled,
      bots: () => bots,
      store: deps.store,
      hadConversation: async () => true,
      sessions: {
        startConversation: async (bot, input) => {
          startedSessions.push(input.sessionId!)
          running.add(input.sessionId!)
          return deps.sessions.startConversation(bot, input)
        },
        sendToChat: unused,
        release: async (id) => {
          released.push(id)
        }
      },
      watchTurns: deps.watchTurns,
      stopTurn: stop,
      turnRunning: deps.turnRunning,
      usageLimitOf: async () => null,
      usageLimitContinues: async () => false,
      closeSupersededLooks: async () => {},
      turnOff: async () => {},
      power: { ...deps.power, awakeNow: () => awake },
      now: deps.now
    })
    expect(runner.lookNow('bot-0')).toEqual({ started: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(startedSessions).toHaveLength(1)

    awake = LOOK_RUN_LIMIT_MS + 1
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(states.get('bot-0')?.runs[0]?.endedAt).toBeDefined()
    // Wedged session is still running: Look now must refuse instead of overlapping.
    expect(runner.lookNow('bot-0')).toEqual({ refused: 'running' })
    expect(tidy.tidyNow('bot-0')).toEqual({ refused: 'busy' })
    expect(startedSessions).toHaveLength(1)
    expect(released).toEqual([])
    const attempts = stop.mock.calls.length
    await runner.tick()
    expect(stop.mock.calls).toHaveLength(attempts)

    // Once the wedged session becomes idle, Look now can start a fresh session.
    running.delete(startedSessions[0])
    expect(runner.lookNow('bot-0')).toEqual({ started: true })
    expect(released).toEqual([startedSessions[0]])
    await vi.advanceTimersByTimeAsync(0)
    expect(startedSessions).toHaveLength(2)
    ends.get(startedSessions[1])?.({ outcome: 'success', message: '' })
    running.delete(startedSessions[1])
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('defers turning off Tidy-up while a timed-out apply is still in flight and skips turnOff if it commits', async () => {
  vi.useFakeTimers()
  try {
    const { states, ends, deps } = rig(1)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
    // Seed LOOK_FAILURES_TO_TURN_OFF - 1 prior failures so one more failure would turn Tidy-up off.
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

    awake = 2 * 60 * 1000
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(turnOff).not.toHaveBeenCalled()
    expect(tidyUpState(states.get('bot-0') ?? {}).runs.at(-1)?.error).toBeDefined()
    expect(tidyUpState(states.get('bot-0') ?? {}).through).toBeUndefined()
    expect(runner.tidyNow('bot-0')).toEqual({ refused: 'running' })

    // In-flight replaceText commits late: reconciled as success, so Tidy-up is NOT turned off.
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

it('runs stripExpiredAttachments after acquiring a slot and bounds it under the read timeout', async () => {
  vi.useFakeTimers()
  try {
    const { states, ends, deps } = rig(3)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
    let activeStrip = 0
    let peakStrip = 0
    const promptsSent: string[] = []
    const stripInputs: string[] = []
    let stripCalls = 0
    const memoryMarker = '- 2026-12-01 keep MEMORY.md verbatim: remember this'
    const baseReadText = deps.fs.readText
    deps.fs = {
      ...deps.fs,
      readText: async (path) =>
        path.endsWith('/MEMORY.md') ? `${memoryMarker}\n` : baseReadText(path)
    }
    deps.stripExpiredAttachments = async (text) => {
      stripCalls += 1
      stripInputs.push(text)
      activeStrip += 1
      peakStrip = Math.max(peakStrip, activeStrip)
      try {
        // First two bots hang on attachment checks; third bot succeeds once a slot frees.
        if (stripCalls <= TIDY_UP_CONCURRENCY) {
          return await new Promise<string>(() => {})
        }
        return text.replace('remember this', 'remember sanitized')
      } finally {
        activeStrip -= 1
      }
    }
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => {
      promptsSent.push(input.text)
      return start(bot, input)
    }
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    // Only slot holders call stripExpiredAttachments; queued bot-2 has not started it yet.
    expect(stripCalls).toBe(TIDY_UP_CONCURRENCY)
    expect(peakStrip).toBe(TIDY_UP_CONCURRENCY)
    expect(promptsSent).toEqual([])

    // Timeout ends the hung attachment reads and frees slots so bot-2 runs with sanitized chats
    // while MEMORY.md lines stay untouched.
    awake = TIDY_UP_RUN_LIMIT_MS + 1
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tidyUpState(states.get('bot-0') ?? {}).runs[0]?.error).toBeDefined()
    expect(tidyUpState(states.get('bot-1') ?? {}).runs[0]?.error).toBeDefined()
    expect(promptsSent).toHaveLength(1)
    expect(stripInputs.every((input) => !input.includes('keep MEMORY.md verbatim'))).toBe(true)
    expect(promptsSent[0]).toContain(memoryMarker)
    expect(promptsSent[0]).toContain('remember sanitized')

    for (const [sessionId, end] of ends) {
      ends.delete(sessionId)
      end({ outcome: 'failure', message: '' })
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('runs each bot after its own custom time and keeps the concurrency limit across shared custom times', async () => {
  const { bots, states, ends, deps, peak } = rig(4)
  // Two bots scheduled at 14:30, two at 23:00; all already ran on Nov 28.
  const prevRan = new Date(2026, 10, 29, 0, 30).getTime()
  bots[0].tidyUp = { on: true, every: 'night', at: '14:30' }
  bots[1].tidyUp = { on: true, every: 'night', at: '14:30' }
  bots[2].tidyUp = { on: true, every: 'night', at: '14:30' }
  bots[3].tidyUp = { on: true, every: 'night', at: '23:00' }
  for (const bot of bots) {
    states.set(bot.id, { ...EMPTY_BOT_LOOK, tidyUp: { runs: [], checkedAt: prevRan } })
  }
  const startedBots: string[] = []
  const start = deps.sessions.startConversation
  deps.sessions.startConversation = (bot, input) => {
    startedBots.push(bot.id)
    return start(bot, input)
  }

  let clock = new Date(2026, 10, 29, 15, 45).getTime()
  deps.now = () => clock
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  for (let finished = 0; finished < 3;) {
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
  expect(startedBots).toEqual(['bot-0', 'bot-1', 'bot-2'])

  // At 00:15 next day, the 23:00 bot becomes due while the 14:30 bots stay done.
  clock = new Date(2026, 10, 30, 0, 15).getTime()
  await runner.tick()
  await settle()
  expect(startedBots).toEqual(['bot-0', 'bot-1', 'bot-2', 'bot-3'])
  for (const [sessionId, end] of ends) {
    ends.delete(sessionId)
    end({ outcome: 'failure', message: '' })
  }
  await settle()
})

it('records a scheduled unread-chats failure so the night stops retrying', async () => {
  const { bots, states, deps } = rig(1)
  deps.newChats = async () => {
    throw new Error('journal read reply (point) exceeds 67108864 bytes')
  }
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  await settle()
  const after = tidyUpState(states.get('bot-0') ?? {})
  expect(after.runs).toHaveLength(1)
  expect(after.runs[0]?.error).toBe(TIDY_UP_FAILURES.unreadChats)
  expect(after.through).toBeUndefined()
  expect(tidyUpOwed(bots[0]!, after, NIGHT + 60_000)).toBe(false)
})

it('turns off Tidy-up when a scheduled unread-chats failure hits the look limit', async () => {
  const { bots, states, deps } = rig(1)
  const priorRuns = Array.from({ length: LOOK_FAILURES_TO_TURN_OFF - 1 }, (_, i) => ({
    sessionId: `prior-${i}`,
    startedAt: NIGHT - (i + 2) * 86_400_000,
    endedAt: NIGHT - (i + 2) * 86_400_000 + 1000,
    error: 'failed'
  }))
  states.set('bot-0', { ...EMPTY_BOT_LOOK, tidyUp: { runs: priorRuns } })
  deps.newChats = async () => {
    throw new Error('journal read reply (point) exceeds 67108864 bytes')
  }
  const turnOff = vi.fn(async (bot) => {
    bot.tidyUp = { ...(bot.tidyUp ?? { every: 'night' as const }), on: false }
  })
  deps.turnOff = turnOff
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  await settle()
  const after = tidyUpState(states.get('bot-0') ?? {})
  expect(after.runs.at(-1)?.error).toBe(TIDY_UP_FAILURES.unreadChats)
  expect(turnOff).toHaveBeenCalledTimes(1)
  // tidyNow still runs when off; another unread failure must not write a second off-note.
  expect(runner.tidyNow(bots[0]!.id)).toEqual({ started: true })
  await settle()
  expect(turnOff).toHaveBeenCalledTimes(1)
})

it('rechecks the Tidy-up auto-off against the bot as saved in the update queue', async () => {
  const { bots, states, deps } = rig(1)
  const priorRuns = Array.from({ length: LOOK_FAILURES_TO_TURN_OFF }, (_, i) => ({
    sessionId: `prior-${i}`,
    startedAt: NIGHT - (i + 1) * 86_400_000,
    endedAt: NIGHT - (i + 1) * 86_400_000 + 1000,
    error: 'failed'
  }))
  states.set('bot-0', { ...EMPTY_BOT_LOOK, tidyUp: { runs: priorRuns } })
  const turnOff = vi.fn<BotTidyUpRunnerDeps['turnOff']>(async () => {})
  deps.turnOff = turnOff
  await turnOffFailedTidyUp(deps, bots[0]!.id, 'unread')
  expect(turnOff).toHaveBeenCalledTimes(1)
  const stillNeeded = turnOff.mock.calls[0]![2]
  expect(stillNeeded(bots[0]!)).toBe(true)
  // Already off (an earlier auto-off saved first), or the owner turned it back on since.
  expect(stillNeeded({ ...bots[0]!, tidyUp: { every: 'night', on: false } })).toBe(false)
  expect(stillNeeded({ ...bots[0]!, tidyUp: { every: 'night', on: true, since: NIGHT + 1 } })).toBe(
    false
  )
})
