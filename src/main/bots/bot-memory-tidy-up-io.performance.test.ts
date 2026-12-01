import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { withLimit } from './bot-background-run'
import { EMPTY_BOT_LOOK, type BotLookState } from './bot-look-around-state'
import { createBotMemoryHistory } from './bot-memory-history'
import type { TidyUpFiles } from './bot-memory-ops-pilot'
import { createBotMemoryRecord } from './bot-memory-record'
import { BotSalvageStore } from './bot-memory-salvage-store'
import { tidyUpState } from './bot-memory-tidy-up'
import { TidyUpHistoryReads } from './bot-memory-tidy-up-reply'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import type { BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner-deps'
import type { BotTurnEnd } from './bot-run-turn-watch'
import { MAX_PENDING_TIDY_UP_APPLIES } from './bot-memory-tidy-up-completion'
import { UnsettledBotSessions } from './bot-unsettled-sessions'

afterEach(() => {
  vi.useRealTimers()
})

it.each([100, 1_000])(
  'bounds salvage admission across %i attempts behind a stalled write',
  async (count) => {
    vi.useFakeTimers()
    const disk = Promise.withResolvers<void>()
    let writes = 0
    const store = new BotSalvageStore({
      read: async () => null,
      write: async () => {
        writes++
        if (writes === 1) {
          await disk.promise
        }
      }
    })
    const month = '2026-11'
    const first = store.recordMoved('first', month, ['first line'], 1)
    const second = store.recordMoved('second', month, ['second line'], 2)
    const admitted = Promise.all([withLimit(first, 10_000), withLimit(second, 10_000)])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await admitted).toEqual(['timed_out', 'timed_out'])

    const attempts = Array.from({ length: count }, (_, index) =>
      withLimit(
        store.recordMoved(`bot-${index}`, month, [`line ${index}`], index + 3),
        10_000
      ).catch(() => 'refused')
    )
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await Promise.all(attempts)).toEqual(Array(count).fill('refused'))
    expect(writes).toBe(1)
    expect(vi.getTimerCount()).toBe(0)

    disk.resolve()
    await Promise.all([first, second])
    await store.recordMoved('recovered', month, ['later line'], count + 3)
    expect(writes).toBe(3)
    const lines = async (botId: string) =>
      Object.values((await store.get(botId)).sources).map(({ line }) => line)
    expect(await lines('first')).toEqual(['first line'])
    expect(await lines('second')).toEqual(['second line'])
    expect(await lines('recovered')).toEqual(['later line'])
  }
)

it.each([100, 1_000])('keeps constant history reactions across %i skipped waits', async (count) => {
  vi.useFakeTimers()
  const disk = Promise.withResolvers<void>()
  let persisted: string | null = null
  const history = createBotMemoryHistory({
    read: async () => persisted,
    write: async (_botId, text) => {
      await disk.promise
      persisted = text
    },
    bots: async () => []
  })
  const botId = 'bot'
  const writing = history.append(
    botId,
    { kind: 'tidy-up' },
    {
      added: [{ line: '- a durable fact', after: null }],
      removed: []
    }
  )
  const pending = history.list(botId)
  const reactions = vi.spyOn(pending, 'then')
  const reads = new TidyUpHistoryReads(history.list)
  const first = reads.read(botId)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await first).toEqual([])
  expect(reactions).toHaveBeenCalledTimes(1)

  const repeated = Promise.all(Array.from({ length: count }, () => reads.read(botId)))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await repeated).toEqual(Array.from({ length: count }, () => []))
  expect(reactions).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)

  disk.resolve()
  await writing
  await pending
  await vi.advanceTimersByTimeAsync(0)
  expect(await reads.read(botId)).toMatchObject([
    { change: { added: [{ line: '- a durable fact' }] } }
  ])
  expect(vi.getTimerCount()).toBe(0)
})

const NIGHT = new Date(2026, 10, 29, 6, 30).getTime()
const VALID_DRAFT_REPLY = 'BEGIN MEMORY.md\n- 2026-11-29 remember this\nEND MEMORY.md'

function testBot(id: string): Bot {
  return {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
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
  }
}

it.each([100, 1_000])(
  'bounds admitted apply I/O and clears holds across %i stalled bot removals, then recovers',
  async (count) => {
    vi.useFakeTimers()
    const survivor = testBot('survivor')
    const bots = new Map<string, Bot>([[survivor.id, survivor]])
    const states = new Map<string, BotLookState>()
    const ends = new Map<string, (end: BotTurnEnd) => void>()
    const sessionByBot = new Map<string, string>()
    const memoryText = new Map<string, string>([[join('/homes', survivor.id, 'MEMORY.md'), '']])
    const stalledReads: (() => void)[] = []
    let finishSurvivorWrite: (() => void) | undefined
    let awake = 0
    let admittedApplyReads = 0
    let inApplyReadPhase = false
    const notedBots: string[] = []
    const turnedOffBots: string[] = []

    const fs: TidyUpFiles = {
      readText: async (path) => {
        if (inApplyReadPhase && path.endsWith('MEMORY.md')) {
          admittedApplyReads += 1
          return new Promise<string | null>((resolve) => stalledReads.push(() => resolve('')))
        }
        return memoryText.get(path) ?? ''
      },
      statFile: async () => null,
      writeText: async (path, text) => {
        memoryText.set(path, text)
        return true
      },
      replaceText: async (path, _before, after) => {
        if (path === join('/homes', survivor.id, 'MEMORY.md') && !finishSurvivorWrite) {
          return new Promise<boolean>((resolve) => {
            finishSurvivorWrite = () => {
              memoryText.set(path, after)
              resolve(true)
            }
          })
        }
        memoryText.set(path, after)
        return true
      },
      makeDirectory: async () => {}
    }
    const record = createBotMemoryRecord(fs)
    const unsettled = new UnsettledBotSessions()
    const deps: BotTidyUpRunnerDeps = {
      unsettled,
      bots: () => [...bots.values()],
      store: {
        get: (botId) => states.get(botId) ?? EMPTY_BOT_LOOK,
        update: (botId, change) => {
          const before = states.get(botId) ?? EMPTY_BOT_LOOK
          const { state, result } = change(before)
          if (state !== before) {
            states.set(botId, state)
          }
          return result
        }
      },
      newChats: async () => [{ title: null, lines: [{ by: 'owner', text: 'remember this' }] }],
      busy: () => false,
      memory: record,
      fs,
      memoryFiles: async () => [],
      homeFolder: (bot) => join('/homes', bot.id),
      sessions: {
        startConversation: async (bot, input) => {
          sessionByBot.set(bot.id, input.sessionId!)
          input.beforeDelivery?.()
          return { sessionId: input.sessionId!, clientMessageId: 'm', fingerprint: 'f' }
        },
        release: async () => {}
      },
      watchTurns: async () => ({
        next: (send) => new Promise<BotTurnEnd>((resolve) => ends.set(send.sessionId, resolve)),
        dispose: () => {}
      }),
      stopTurn: async () => ({ outcome: 'accepted' }),
      turnRunning: () => false,
      noteTidied: (bot) => notedBots.push(bot.id),
      turnOff: async (bot) => {
        turnedOffBots.push(bot.id)
      },
      power: {
        settled: () => true,
        checkFullWake: async () => true,
        suspends: () => 0,
        epoch: () => 0,
        awakeNow: () => awake,
        wallNow: () => awake,
        holdAwake: () => () => {}
      },
      now: () => NIGHT
    }
    const runner = new BotTidyUpRunner(deps)

    // 1. Start a surviving bot whose in-flight MEMORY.md write stalls past the apply deadline.
    expect(runner.tidyNow(survivor.id)).toEqual({ started: true })
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionByBot.get(survivor.id)!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    await vi.advanceTimersByTimeAsync(0)
    expect(finishSurvivorWrite).toBeDefined()
    awake += 2 * 60 * 1000
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(runner.slots.holds(survivor.id)).toBe(true)

    // 2. Churn N bots whose apply reads stall, time out, and are deleted.
    const removedIds: string[] = []
    for (let index = 0; index < count; index += 1) {
      const bot = testBot(`churn-${index}`)
      bots.set(bot.id, bot)
      inApplyReadPhase = false
      expect(runner.tidyNow(bot.id)).toEqual({ started: true })
      await vi.advanceTimersByTimeAsync(0)
      inApplyReadPhase = true
      const readsBefore = admittedApplyReads
      ends.get(sessionByBot.get(bot.id)!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
      await vi.advanceTimersByTimeAsync(0)
      if (admittedApplyReads > readsBefore) {
        awake += 2 * 60 * 1000
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
      }
      bots.delete(bot.id)
      states.delete(bot.id)
      record.removed(bot.id)
      unsettled.forget(bot.id)
      removedIds.push(bot.id)
    }

    // Admitted stalled apply I/O stays bounded (<= MAX_PENDING_TIDY_UP_APPLIES - 1 for churn alongside survivor)
    // and no removed bot retains a per-bot hold.
    expect(admittedApplyReads).toBeLessThanOrEqual(MAX_PENDING_TIDY_UP_APPLIES - 1)
    expect(removedIds.filter((id) => runner.slots.holds(id))).toEqual([])
    expect(runner.slots.holds(survivor.id)).toBe(true)
    expect(runner.tidyNow(survivor.id)).toEqual({ refused: 'running' })
    expect(vi.getTimerCount()).toBe(0)

    // 3. Recovery: stalled reads settle and survivor's accepted write commits late.
    inApplyReadPhase = false
    stalledReads.forEach((resolve) => resolve())
    finishSurvivorWrite?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(memoryText.get(join('/homes', survivor.id, 'MEMORY.md'))).toContain('remember this')
    const survivorState = tidyUpState(states.get(survivor.id) ?? {})
    expect(survivorState.through).toBe(NIGHT)
    expect(survivorState.runs.at(-1)?.error).toBeUndefined()
    expect(survivorState.last?.learned).toHaveLength(1)
    expect(runner.slots.holds(survivor.id)).toBe(false)
    expect(notedBots).toEqual([survivor.id])
    expect(turnedOffBots).toEqual([])
    expect(removedIds.filter((id) => states.has(id))).toEqual([])

    // 4. Later healthy work advances cleanly.
    const recovered = testBot('recovered')
    bots.set(recovered.id, recovered)
    memoryText.set(join('/homes', recovered.id, 'MEMORY.md'), '')
    expect(runner.tidyNow(recovered.id)).toEqual({ started: true })
    await vi.advanceTimersByTimeAsync(0)
    ends.get(sessionByBot.get(recovered.id)!)?.({ outcome: 'success', message: VALID_DRAFT_REPLY })
    await vi.advanceTimersByTimeAsync(0)

    expect(memoryText.get(join('/homes', recovered.id, 'MEMORY.md'))).toContain('remember this')
    expect(tidyUpState(states.get(recovered.id) ?? {}).through).toBe(NIGHT)
    expect(runner.slots.holds(recovered.id)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  }
)
