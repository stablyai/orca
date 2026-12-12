import { expect, it } from 'vitest'
import { applyBotMemoryChange } from '../../shared/bot-memory-lines'
import { BotLookAroundStore } from './bot-look-around-store'
import { BotTidyUpRunner, type BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner'
import { makeTestBot } from './bot.test-fixture'

type Read = { from: number; until: number; sessionIds?: readonly string[] }

/** A runner whose slot wait moves the clock, and whose reply is `draft` over `memory`. */
function rig(
  start: { through: number; pendingChats?: { until: number; sessionIds: string[] } },
  draft: (memory: string) => string
) {
  const bot = makeTestBot()
  let now = 300
  let disk: string | null = ''
  const reads: Read[] = []
  let reply = ''
  const reopen = () =>
    new BotLookAroundStore({ read: () => disk, write: async (v) => void (disk = v) }, () => {})
  const store = reopen()
  store.update(bot.id, (state) => ({
    state: { ...state, tidyUp: { runs: [], ...start } },
    result: null
  }))
  const deps: BotTidyUpRunnerDeps = {
    bots: () => [bot],
    store,
    busy: () => false,
    now: () => now,
    homeFolder: () => '/memory',
    memoryFiles: async () => [],
    newChats: async (_bot, from, until, sessionIds) => {
      reads.push({ from, until, sessionIds })
      return [{ sessionId: 'chat', title: null, lines: [{ by: 'owner', text: 'x' }] }]
    },
    fs: {
      readText: async () => disk ?? '',
      statFile: async () => null,
      makeDirectory: async () => {},
      writeText: async () => true,
      replaceText: async () => true
    },
    memory: {
      history: async () => [],
      change: async (_bot, _folder, _by, make, beforeWrite) => {
        const change = await make(disk ?? '', null)
        await beforeWrite?.(change)
        disk = applyBotMemoryChange(disk ?? '', change)
        return change
      }
    },
    sessions: {
      startConversation: async (_bot, { sessionId }) => {
        reply = draft(disk ?? '')
        return { sessionId: sessionId!, clientMessageId: 'm', fingerprint: 'p' }
      },
      release: async () => {}
    },
    watchTurns: async () => ({
      next: async () => ({ outcome: 'success', message: reply }),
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
      awakeNow: () => now,
      wallNow: () => now,
      holdAwake: () => () => {}
    }
  }
  const applied = Promise.withResolvers<void>()
  deps.changed = (botId) => botId === bot.id && applied.resolve()
  const runner = new BotTidyUpRunner(deps)
  // Tidy now waits for a slot; the clock moves while it waits, so it rereads.
  runner.slots.take = async () => {
    now = 350
    return () => applied.resolve()
  }
  return { bot, runner, store, reads, applied }
}

const complete = (memory: string, added: string[]): string =>
  [
    'BEGIN MEMORY.md',
    memory.trimEnd(),
    ...added,
    'END MEMORY.md',
    'BEGIN CHAT COVERAGE',
    'COMPLETE',
    'END CHAT COVERAGE'
  ].join('\n')

it('reads a replay to its own bound, never past it', async () => {
  const { bot, runner, store, reads, applied } = rig(
    { through: 0, pendingChats: { until: 100, sessionIds: ['chat'] } },
    (memory) => complete(memory, ['- 2026-01-01 a'])
  )
  runner.tidyNow(bot.id)
  await applied.promise

  expect(reads).toEqual([
    { from: 0, until: 100, sessionIds: ['chat'] },
    { from: 0, until: 100, sessionIds: ['chat'] }
  ])
  // A complete draft of the replay's own window settles it: the cursor takes that window's end.
  expect(store.get(bot.id).tidyUp?.through).toBe(100)
  expect(store.get(bot.id).tidyUp?.pendingChats).toBeUndefined()
})

it('keeps a fresh window it waited for, so chats spoken in the wait replay next time', async () => {
  // One fact written and more said than the draft had room for: the run reports partial coverage,
  // so the window it read is kept to replay.
  const { bot, runner, store, applied } = rig({ through: 0 }, (memory) =>
    complete(memory, ['- 2026-01-01 a']).replace('COMPLETE', 'PARTIAL')
  )
  runner.tidyNow(bot.id)
  await applied.promise

  const tidyUp = store.get(bot.id).tidyUp
  expect(tidyUp?.through).toBe(0)
  expect(tidyUp?.pendingChats).toMatchObject({ until: 350, sessionIds: ['chat'] })
})
