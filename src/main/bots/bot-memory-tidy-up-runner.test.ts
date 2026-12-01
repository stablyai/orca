import { expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { LOOK_FAILURES_TO_TURN_OFF } from './bot-look-around-failures'
import { BotLookAroundRunner, LOOK_RUN_LIMIT_MS } from './bot-look-around-runner'
import { createBotMemoryRecord } from './bot-memory-record'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import { TIDY_UP_CONCURRENCY } from './bot-tidy-up-slots'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { TIDY_UP_RUN_LIMIT_MS, tidyUpState } from './bot-memory-tidy-up'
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

it('does not discard applied memory or starve slots when history or salvage stalls', async () => {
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

it('keeps timers, turn-watch listeners, and concurrency bounded across N and 10N bots with wedged runs', async () => {
  vi.useFakeTimers()
  try {
    const runScale = async (count: number) => {
      const { states, ends, deps } = rig(count)
      let awake = 0
      deps.power = { ...deps.power, awakeNow: () => awake }
      const wedged = new Set<string>()
      let setups = 0
      let disposes = 0
      let activeNonWedged = 0
      let admittedPeak = 0
      const baseWatch = deps.watchTurns
      deps.watchTurns = async () => {
        setups++
        const inner = await baseWatch()
        return {
          next: inner.next,
          dispose: () => {
            disposes++
            inner.dispose()
          }
        }
      }
      const start = deps.sessions.startConversation
      deps.sessions.startConversation = (bot, input) => {
        if (bot.id === 'bot-0' || bot.id === 'bot-1') {
          wedged.add(input.sessionId!)
        } else {
          activeNonWedged++
          admittedPeak = Math.max(admittedPeak, activeNonWedged)
        }
        return start(bot, input)
      }
      deps.turnRunning = (sessionId) => wedged.has(sessionId)
      const runner = new BotTidyUpRunner(deps)
      await runner.tick()
      await vi.advanceTimersByTimeAsync(0)

      // Wedge bot-0 and bot-1 past turn limit + stop bound.
      awake = TIDY_UP_RUN_LIMIT_MS + 1
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000)

      // Drain all remaining bots.
      for (let step = 0; step < count + 5; step++) {
        await vi.advanceTimersByTimeAsync(0)
        const pending = [...ends.entries()].filter(([id]) => !wedged.has(id))
        if (pending.length === 0) {
          break
        }
        for (const [sessionId, end] of pending) {
          ends.delete(sessionId)
          activeNonWedged--
          end({ outcome: 'failure', message: '' })
        }
      }
      await vi.advanceTimersByTimeAsync(0)

      const finished = [...states.values()].filter((s) => tidyUpState(s).runs[0]?.endedAt).length
      expect(finished).toBe(count)
      expect(admittedPeak).toBeLessThanOrEqual(TIDY_UP_CONCURRENCY)
      expect(disposes).toBe(setups)
      expect(vi.getTimerCount()).toBe(0)
    }

    await runScale(4)
    await runScale(40)
  } finally {
    vi.useRealTimers()
  }
})

it('preserves Look around same-bot turn ownership when stopUntilIdle times out', async () => {
  vi.useFakeTimers()
  try {
    const { bots, states, ends, deps } = rig(1)
    bots[0].lookAround = { on: true, every: '1h', focus: '' }
    let awake = 0
    const running = new Set<string>()
    const startedSessions: string[] = []
    const runner = new BotLookAroundRunner({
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
        release: async () => {}
      },
      watchTurns: deps.watchTurns,
      stopTurn: async () => ({ outcome: 'refused', reason: 'agent_not_reachable' }),
      turnRunning: (sessionId) => running.has(sessionId),
      usageLimitOf: async () => null,
      usageLimitContinues: async () => false,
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
    expect(startedSessions).toHaveLength(1)

    // Once the wedged session becomes idle, Look now can start a fresh session.
    running.delete(startedSessions[0])
    expect(runner.lookNow('bot-0')).toEqual({ started: true })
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

it('reconciles watermark, summary, and note when an in-flight replaceText commits after apply timeout', async () => {
  vi.useFakeTimers()
  try {
    const { states, ends, deps } = rig(1)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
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
    const notes: number[] = []
    deps.noteTidied = (_bot, note) => notes.push(note.changes)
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
    await vi.advanceTimersByTimeAsync(0)
    expect(finishReplace).toBeDefined()

    // Apply times out while replaceText is already in flight on disk.
    awake = 2 * 60 * 1000
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(tidyUpState(states.get('bot-0') ?? {}).runs[0]?.error).toBeDefined()
    expect(tidyUpState(states.get('bot-0') ?? {}).through).toBeUndefined()
    expect(runner.tidyNow('bot-0')).toEqual({ refused: 'running' })

    // In-flight replaceText commits late: watermark, summary, note, and run outcome reconcile.
    finishReplace?.()
    await vi.advanceTimersByTimeAsync(0)
    const after = tidyUpState(states.get('bot-0') ?? {})
    expect(after.through).toBeDefined()
    expect(after.runs[0]?.error).toBeUndefined()
    expect(after.last).toBeDefined()
    expect(notes).toEqual([1])
    expect(runner.slots.holds('bot-0')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('retries Stop on subsequent ticks so a bot recovers after a transient Stop failure', async () => {
  vi.useFakeTimers()
  try {
    const { ends, deps } = rig(1)
    let awake = 0
    deps.power = { ...deps.power, awakeNow: () => awake }
    const running = new Set<string>()
    let stopRecovers = false
    let stopCalls = 0
    let sessionId = ''
    const start = deps.sessions.startConversation
    deps.sessions.startConversation = (bot, input) => {
      sessionId = input.sessionId!
      running.add(sessionId)
      return start(bot, input)
    }
    deps.turnRunning = (id) => running.has(id)
    deps.stopTurn = async (id) => {
      stopCalls++
      if (stopRecovers) {
        running.delete(id)
        return { outcome: 'accepted' }
      }
      return { outcome: 'refused', reason: 'agent_not_reachable' }
    }
    const runner = new BotTidyUpRunner(deps)
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)

    awake = TIDY_UP_RUN_LIMIT_MS + 1
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(runner.tidyNow('bot-0')).toEqual({ refused: 'busy' })
    const callsBeforeRecovery = stopCalls

    // Cancellation recovers: next scheduler tick retries Stop and clears the unsettled session.
    stopRecovers = true
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(stopCalls).toBe(callsBeforeRecovery + 1)
    expect(runner.tidyNow('bot-0')).toEqual({ started: true })
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionId)?.({ outcome: 'failure', message: '' })
    running.delete(sessionId)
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
    deps.turnOff = turnOff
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

    // In-flight replaceText commits late: reconciled as success, so Tidy-up is NOT turned off.
    finishReplace?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(turnOff).not.toHaveBeenCalled()
    expect(tidyUpState(states.get('bot-0') ?? {}).through).toBeDefined()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
