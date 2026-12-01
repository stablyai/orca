import { expect, it } from 'vitest'
import { applyBotMemoryChange } from '../../shared/bot-memory-lines'
import { BotLookAroundStore } from './bot-look-around-store'
import { BotTidyUpRunner, type BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner'
import { makeTestBot } from './bot.test-fixture'

it('recovers the seventh fact from a quiet chat after a capped draft and a restart', async () => {
  const bot = makeTestBot()
  const facts = Array.from({ length: 7 }, (_, i) => `I prefer option ${i + 1}.`)
  const spokenAt = 150
  let now = 200
  let file = ''
  let disk: string | null = null
  const io = {
    read: () => disk,
    write: async (value: string) => {
      disk = value
    }
  }
  const openStore = () => new BotLookAroundStore(io, () => {})
  let store = openStore()
  store.update(bot.id, (state) => ({
    state: { ...state, tidyUp: { runs: [], through: 100 } },
    result: null
  }))
  async function run() {
    let reply = ''
    const finished = Promise.withResolvers<void>()
    const deps: BotTidyUpRunnerDeps = {
      bots: () => [bot],
      store,
      busy: () => false,
      now: () => now,
      homeFolder: () => '/memory',
      memoryFiles: async () => [],
      newChats: async (_bot, since, until, sessionIds) =>
        since <= spokenAt && spokenAt < until && (!sessionIds || sessionIds.includes('quiet'))
          ? [
              {
                sessionId: 'quiet',
                title: null,
                lines: facts.map((text) => ({ by: 'owner', text }))
              }
            ]
          : [],
      fs: {
        readText: async () => file,
        statFile: async () => null,
        makeDirectory: async () => {},
        writeText: async () => true,
        replaceText: async () => true
      },
      memory: {
        history: async () => [],
        change: async (_bot, _folder, _by, make, beforeWrite) => {
          const change = await make(file, null)
          await beforeWrite?.(change)
          file = applyBotMemoryChange(file, change)
          return change
        }
      },
      sessions: {
        startConversation: async (_bot, { sessionId, text }) => {
          const missing = facts.filter(
            (fact) => text.includes(`Owner: ${fact}`) && !file.includes(fact)
          )
          const add = missing.slice(0, 6).map((fact) => `- 2026-01-01 ${fact}`)
          reply = [
            'BEGIN MEMORY.md',
            file.trimEnd(),
            ...add,
            'END MEMORY.md',
            'BEGIN CHAT COVERAGE',
            'COMPLETE',
            'END CHAT COVERAGE'
          ].join('\n')
          return { sessionId: sessionId!, clientMessageId: 'm', fingerprint: 'p' }
        },
        release: async () => {
          finished.resolve()
        }
      },
      watchTurns: async () => ({
        next: async () => ({ outcome: 'success', message: reply }),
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
        awakeNow: () => now,
        wallNow: () => now,
        holdAwake: () => () => {}
      }
    }
    expect(new BotTidyUpRunner(deps).tidyNow(bot.id)).toEqual({ started: true })
    await finished.promise
    await store.flushed()
  }

  await run()
  expect(file.trimEnd().split('\n')).toHaveLength(6)
  store = openStore()
  expect(store.get(bot.id).tidyUp).toMatchObject({
    through: 100,
    pendingChats: { until: 200, sessionIds: ['quiet'] }
  })
  now = 300
  await run()
  expect(file.trimEnd().split('\n')).toEqual(facts.map((fact) => `- 2026-01-01 ${fact}`))
  expect(openStore().get(bot.id).tidyUp?.through).toBe(200)
  expect(openStore().get(bot.id).tidyUp?.pendingChats).toBeUndefined()
})
