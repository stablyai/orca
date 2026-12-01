import { expect, it } from 'vitest'
import { applyBotMemoryChange } from '../../shared/bot-memory-lines'
import { BotLookAroundStore } from './bot-look-around-store'
import { BotTidyUpRunner, type BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner'
import { makeTestBot } from './bot.test-fixture'

it.each([false, true])(
  'recovers a capped draft after restart (pilot: %s)',
  async (switchToPilot) => {
    const bot = makeTestBot()
    const facts = Array.from({ length: 7 }, (_, i) => `I prefer option ${i + 1}.`)
    const spokenAt = 150
    let now = 200
    let pilot = false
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
          statFile: async () => (pilot ? { size: 0, mtimeMs: 1 } : null),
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
            if (pilot) {
              reply = '[]'
            }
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
    if (switchToPilot) {
      pilot = true
      now = 250
      await run()
      store = openStore()
      expect(store.get(bot.id).tidyUp?.through).toBe(200)
      expect(store.get(bot.id).tidyUp?.pendingChats).toBeUndefined()
      now = 275
      await run()
      store = openStore()
      expect(store.get(bot.id).tidyUp?.through).toBe(275)
      expect(store.get(bot.id).tidyUp?.pausedDraft).toEqual({
        from: 100,
        until: 200,
        sessionIds: ['quiet']
      })
      pilot = false
    }
    now = 300
    await run()
    expect(file.trimEnd().split('\n')).toEqual(facts.map((fact) => `- 2026-01-01 ${fact}`))
    expect(openStore().get(bot.id).tidyUp?.through).toBe(200)
    expect(openStore().get(bot.id).tidyUp?.pendingChats).toBeUndefined()
    expect(openStore().get(bot.id).tidyUp?.pausedDraft).toBeUndefined()
  }
)
