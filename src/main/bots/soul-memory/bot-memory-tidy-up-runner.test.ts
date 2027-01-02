import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { LOOK_FAILURES_TO_TURN_OFF } from '../look-around/bot-look-around-failures'
import { createBotMemoryRecord } from './bot-memory-record'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import { TIDY_UP_CONCURRENCY } from './bot-tidy-up-slots'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import { TIDY_UP_FAILURES, tidyUpOwed, tidyUpState } from './bot-memory-tidy-up'
import type { BotTurnEnd } from '../runs/bot-run-turn-watch'
import { EMPTY_BOT_LOOK, type BotLookState } from '../look-around/bot-look-around-state'
import type { LookUsageLimit } from '../automations/bot-background-run-history'
import type { TidyUpFiles } from './bot-memory-ops-pilot'

const NIGHT = new Date(2026, 10, 29, 6, 30).getTime()

const unused = async (): Promise<never> => {
  throw new Error('not used here')
}

const memoryPath = (botId: string): string => join(`/homes/${botId}`, 'MEMORY.md')

/** A bot home with no pilot marker, its MEMORY.md read by `readText`. */
function files(readText: TidyUpFiles['readText']): TidyUpFiles {
  return {
    readText,
    statFile: async () => null,
    writeText: unused,
    replaceText: unused,
    makeDirectory: unused,
    fileMissing: unused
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
    allBots: () => bots,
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
    ownSkills: async () => '',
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
    usageLimitOf: async () => null,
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

it('ends runs whose reads hang past the limit before their slots go, and they never start late (#52673)', async () => {
  vi.useFakeTimers()
  try {
    const { states, deps, peak } = rig(3)
    let awake = 0
    let holds = 0
    deps.power = { ...deps.power, awakeNow: () => awake, holdAwake: () => (holds++, () => {}) }
    const late: (() => void)[] = []
    const hung = new Set([memoryPath('bot-0'), memoryPath('bot-1')])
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

it('still runs when the skills folder cannot be read', async () => {
  const { ends, deps } = rig(1)
  deps.ownSkills = unused
  await new BotTidyUpRunner(deps).tick()
  await settle()
  expect(ends.size).toBe(1)
})

const VALID_DRAFT_REPLY = 'BEGIN MEMORY.md\n- 2026-11-29 remember this\nEND MEMORY.md'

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
        if (!readPhase && (path === memoryPath('bot-0') || path === memoryPath('bot-1'))) {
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
      makeDirectory: async () => {},
      fileMissing: async () => false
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
    expect(writes).toEqual([memoryPath('bot-2')])

    // Late callbacks for bot-0 and bot-1 now resolve: fenced, so neither writes MEMORY.md,
    // and once settled bot-0 is unblocked and peak concurrency never exceeded TIDY_UP_CONCURRENCY.
    readPhase = true
    lateReads.forEach((resolve) => resolve())
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toEqual([memoryPath('bot-2')])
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
    const memoryText = new Map<string, string>([[memoryPath('bot-0'), '']])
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
      makeDirectory: async () => {},
      fileMissing: async () => false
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

it('reads the same chats again after a refused draft or one over the nightly limit, so no fact is lost', async () => {
  vi.useFakeTimers()
  try {
    const { ends, deps } = rig(1)
    let clock = NIGHT
    deps.now = () => clock
    const readFrom: number[] = []
    const chats = deps.newChats
    deps.newChats = (bot, since) => (readFrom.push(since), chats(bot, since))
    let memory = '- 2026-11-01 old fact\n'
    const fs: TidyUpFiles = {
      ...files(async (path) => (path.endsWith('MEMORY.md') ? memory : null)),
      replaceText: async (_path, _before, after) => ((memory = after), true),
      makeDirectory: async () => {},
      fileMissing: async () => true
    }
    deps.fs = fs
    deps.memory = createBotMemoryRecord(fs)
    const runner = new BotTidyUpRunner(deps)
    const facts = Array.from({ length: 10 }, (_, n) => `- 2026-11-29 new fact ${n}`)
    const all = `${[...facts, '- 2026-11-01 old fact'].join('\n')}\n`
    const night = async (index = all) => {
      await runner.tick()
      await vi.advanceTimersByTimeAsync(0)
      const [sessionId, end] = [...ends][0]
      ends.delete(sessionId)
      end({ outcome: 'success', message: `BEGIN MEMORY.md\n${index}END MEMORY.md` })
      await vi.advanceTimersByTimeAsync(0)
      clock += 86_400_000
    }
    await night('- 2026-11-29 new fact 0: memory/gone.md\n- 2026-11-01 old fact\n')
    expect(memory).toBe('- 2026-11-01 old fact\n')
    await night()
    expect(memory).toBe(`${[...facts.slice(0, 6), '- 2026-11-01 old fact'].join('\n')}\n`)
    await night()
    expect(memory).toBe(all)
    await night()
    const first = NIGHT - 86_400_000
    expect(readFrom).toEqual([first, first, first, NIGHT + 2 * 86_400_000])
  } finally {
    vi.useRealTimers()
  }
})

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS

/** One bot whose Tidy-up turns end at once; needs fake timers. */
function nightsRig() {
  const { states, ends, deps } = rig(1)
  const host: { clock: number; limit: LookUsageLimit | null } = { clock: NIGHT, limit: null }
  deps.now = () => host.clock
  deps.usageLimitOf = async () => host.limit
  deps.turnOff = vi.fn(async () => {})
  const runner = new BotTidyUpRunner(deps)
  const tickAt = async (
    at: number,
    end: BotTurnEnd = { outcome: 'failure', message: '' }
  ): Promise<void> => {
    host.clock = at
    await runner.tick()
    await vi.advanceTimersByTimeAsync(0)
    const running = [...ends.values()]
    ends.clear()
    running.forEach((settleTurn) => settleTurn(end))
    await vi.advanceTimersByTimeAsync(0)
  }
  return { host, deps, tickAt, runs: () => tidyUpState(states.get('bot-0') ?? {}).runs }
}

it('runs a Tidy-up its usage limit stopped once more after the reset, never as a failure', async () => {
  vi.useFakeTimers()
  try {
    const { host, deps, tickAt, runs } = nightsRig()
    const nights = LOOK_FAILURES_TO_TURN_OFF / 2
    for (let night = 0; night < nights; night++) {
      const at = NIGHT + night * DAY_MS
      const known = night % 2 === 0
      const reset = at + (known ? 20 : 60) * MINUTE_MS
      host.limit = known ? { resetsAt: reset } : {}
      await tickAt(at)
      await tickAt(reset - MINUTE_MS)
      expect(runs()).toHaveLength(night * 2 + 1)
      // The retry stops too, its reset unknown or already past.
      await tickAt(reset)
      await tickAt(reset + 61 * MINUTE_MS)
      await tickAt(at + 20 * 60 * MINUTE_MS)
      expect(runs()).toHaveLength(night * 2 + 2)
    }
    expect(runs().every((run) => run.usageLimited)).toBe(true)
    expect(deps.turnOff).not.toHaveBeenCalled()

    host.limit = null
    await tickAt(NIGHT + nights * DAY_MS)
    await tickAt(NIGHT + nights * DAY_MS + 120 * MINUTE_MS)
    expect(runs()).toHaveLength(LOOK_FAILURES_TO_TURN_OFF + 1)
    expect(runs().at(-1)?.usageLimited).toBeUndefined()
    expect(runs().flatMap((run, index) => (run.alerted ? [index] : []))).toEqual([0])

    host.limit = { resetsAt: NIGHT + 30 * DAY_MS }
    await tickAt(NIGHT + (nights + 1) * DAY_MS)
    await tickAt(NIGHT + (nights + 1) * DAY_MS + 120 * MINUTE_MS)
    expect(runs()).toHaveLength(LOOK_FAILURES_TO_TURN_OFF + 2)
    await tickAt(NIGHT + (nights + 2) * DAY_MS)
    expect(runs()).toHaveLength(LOOK_FAILURES_TO_TURN_OFF + 3)
  } finally {
    vi.useRealTimers()
  }
})

it('notifies of nightly usage-limit stops once, until a night finishes without one', async () => {
  vi.useFakeTimers()
  try {
    const { host, tickAt, runs } = nightsRig()
    const finished: BotTurnEnd = { outcome: 'success', message: 'MEMORY.md unchanged' }
    const stopThenRetry = async (night: number): Promise<void> => {
      const at = NIGHT + night * DAY_MS
      host.limit = { resetsAt: at + 20 * MINUTE_MS }
      await tickAt(at)
      await tickAt(at + 20 * MINUTE_MS, finished)
    }
    await stopThenRetry(0)
    await stopThenRetry(1)
    await stopThenRetry(2)
    await tickAt(NIGHT + 3 * DAY_MS, finished)
    await stopThenRetry(4)
    expect(
      runs().map(
        (run) => (run.usageLimited ? 'limit' : (run.error ?? 'ok')) + (run.alerted ? '!' : '')
      )
    ).toEqual(['limit!', 'ok', 'limit', 'ok', 'limit', 'ok', 'ok', 'limit!', 'ok'])

    // Long enough that the history drops the stop that notified.
    for (let night = 5; night < 22; night++) {
      await stopThenRetry(night)
    }
    expect(runs().filter((run) => run.usageLimited)).toHaveLength(15)
    expect(runs().filter((run) => run.alerted)).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

it('releases a restart-abandoned Tidy-up run once idle without waiting for a slot', async () => {
  const { bots, states, ends, deps } = rig(1)
  let running = true
  const released: string[] = []
  deps.turnRunning = () => running
  deps.sessions.release = async (sessionId) => {
    released.push(sessionId)
  }
  const abandoned = { sessionId: 'abandoned-1', startedAt: NIGHT - MINUTE_MS }
  states.set('bot-0', { ...EMPTY_BOT_LOOK, tidyUp: { checkedAt: NIGHT, runs: [abandoned] } })
  const runner = new BotTidyUpRunner(deps)
  await runner.tick()
  expect(tidyUpState(states.get('bot-0') ?? {}).runs[0]).toMatchObject({
    sessionId: 'abandoned-1',
    endedAt: NIGHT,
    error: TIDY_UP_FAILURES.unfinished
  })
  expect(released).toEqual([])
  expect(tidyUpOwed(bots[0], tidyUpState(states.get('bot-0') ?? {}), NIGHT)).toBe(false)

  running = false
  await runner.tick()
  expect(released).toEqual(['abandoned-1'])
  expect(ends.size).toBe(0)
})
