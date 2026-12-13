import { expect, it } from 'vitest'
import { applyBotMemoryChange } from '../../shared/bot-memory-lines'
import { BotLookAroundStore } from './bot-look-around-store'
import { memorySnapshot } from './bot-memory-ops'
import type { BotTidyUpState } from './bot-memory-tidy-up'
import { BotTidyUpRunner, type BotTidyUpRunnerDeps } from './bot-memory-tidy-up-runner'
import { makeTestBot } from './bot.test-fixture'

const FACTS = Array.from({ length: 7 }, (_, i) => `I prefer option ${i + 1}.`)

const LATER_FACT = 'I prefer a Wednesday update.'

type Chat = { sessionId: string; spokenAt: number; lines: string[] }

/** One tidy-up harness whose marker can flip between its pre-wait and post-wait reads. */
function makeHarness(initialFile: string) {
  const bot = makeTestBot()
  let now = 300
  let pilot = false
  let file = initialFile
  let disk: string | null = null
  let flipOnFirstRead: (() => void) | null = null
  const chats: Chat[] = []
  const io = { read: () => disk, write: async (value: string) => void (disk = value) }
  const openStore = () => new BotLookAroundStore(io, () => {})
  let store = openStore()
  async function run() {
    const finished = Promise.withResolvers<void>()
    let reply = ''
    const deps: BotTidyUpRunnerDeps = {
      bots: () => [bot],
      store,
      busy: () => false,
      now: () => now,
      homeFolder: () => '/memory',
      memoryFiles: async () => [],
      newChats: async (_bot, since, until, sessionIds) => {
        const flip = flipOnFirstRead
        flipOnFirstRead = null
        flip?.()
        const inside = chats.filter(
          (chat) =>
            since <= chat.spokenAt &&
            chat.spokenAt < until &&
            (!sessionIds || sessionIds.includes(chat.sessionId))
        )
        return [...Map.groupBy(inside, (chat) => chat.sessionId)].map(([sessionId, entries]) => ({
          sessionId,
          title: null,
          lines: entries.flatMap((entry) =>
            entry.lines.map((text) => ({ by: 'owner' as const, text }))
          )
        }))
      },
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
          if (pilot) {
            // An ops reply: retire one fact line after the status move, else nothing. A success.
            const { statusMigrationPlan } = await import('./bot-memory-status-migration')
            const moved = statusMigrationPlan(file, '2026-01-02')
            const shown = moved ? applyBotMemoryChange(file, moved.change) : file
            const target = memorySnapshot(shown).find((line) => line.raw.includes('the build uses'))
            reply = target
              ? JSON.stringify([{ op: 'retire', line: target.ref, reason: 'done' }])
              : '[]'
          } else {
            const missing = [...FACTS, LATER_FACT].filter(
              (fact) => text.includes(`Owner: ${fact}`) && !file.includes(fact)
            )
            reply = [
              'BEGIN MEMORY.md',
              file.trimEnd(),
              ...missing.slice(0, 6).map((fact) => `- 2026-01-01 ${fact}`),
              'END MEMORY.md',
              'BEGIN CHAT COVERAGE',
              'COMPLETE',
              'END CHAT COVERAGE'
            ].join('\n')
          }
          return { sessionId: sessionId!, clientMessageId: 'm', fingerprint: 'p' }
        },
        release: async () => finished.resolve()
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
    store = openStore()
  }
  return {
    bot,
    chats,
    state: () => store.get(bot.id).tidyUp,
    setPilot: (on: boolean) => void (pilot = on),
    setNow: (at: number) => void (now = at),
    seed: (tidyUp: BotTidyUpState) =>
      store.update(bot.id, (state) => ({ state: { ...state, tidyUp }, result: null })),
    flipDuringWait: (to: boolean) => void (flipOnFirstRead = () => (pilot = to)),
    run,
    file: () => file,
    lines: () => (file.trim() === '' ? [] : file.trimEnd().split('\n')),
    factLines: () =>
      file
        .trimEnd()
        .split('\n')
        .filter((line) => line.startsWith('- '))
  }
}

it.each([false, true])(
  'recovers a capped draft after restart (pilot: %s)',
  async (switchToPilot) => {
    const h = makeHarness('')
    h.chats.push(
      { sessionId: 'quiet', spokenAt: 150, lines: FACTS },
      { sessionId: 'quiet', spokenAt: 250, lines: [LATER_FACT] }
    )
    h.seed({ runs: [], through: 100 })
    const all = FACTS.map((fact) => `- 2026-01-01 ${fact}`)

    h.setNow(200)
    await h.run()
    expect(h.lines()).toHaveLength(6)
    expect(h.state()).toMatchObject({
      through: 100,
      pendingChats: { until: 200, sessionIds: ['quiet'] }
    })

    if (switchToPilot) {
      h.setPilot(true)
      h.setNow(250)
      await h.run()
      expect(h.state()?.through).toBe(200)
      expect(h.state()?.pendingChats).toBeUndefined()
      h.setNow(275)
      await h.run()
      expect(h.state()?.through).toBe(275)
      expect(h.state()?.pausedDraft).toEqual({ from: 100, until: 200, sessionIds: ['quiet'] })
      h.setPilot(false)
    }
    h.setNow(300)
    await h.run()
    expect(h.factLines()).toEqual(all)
    expect(h.state()?.through).toBe(200)
    expect(h.state()?.pendingChats).toBeUndefined()
    expect(h.state()?.pausedDraft).toBeUndefined()

    // The next fresh scan can now record the later message from the same session.
    h.setNow(350)
    await h.run()
    expect(h.factLines()).toEqual([...all, `- 2026-01-01 ${LATER_FACT}`])
  }
)

it('reads the draft under the settled mode when the marker turns off during the wait (#51065)', async () => {
  const h = makeHarness('')
  h.chats.push({ sessionId: 'a', spokenAt: 150, lines: FACTS.slice(0, 6) })
  h.seed({ runs: [], through: 100, pausedDraft: { from: 100, until: 200, sessionIds: ['a'] } })
  // Selected under pilot; the marker turns off while the run waits, before its post-wait read.
  h.setPilot(true)
  h.flipDuringWait(false)
  await h.run()
  // The run re-selected the draft's window and applied its chats in this run: the draft is gone
  // because its input was read, not cleared unseen.
  expect(h.state()?.pausedDraft).toBeUndefined()
  expect(h.factLines()).toEqual(FACTS.slice(0, 6).map((fact) => `- 2026-01-01 ${fact}`))
})

it('keeps a pending pilot window when the marker turns on during the wait (#51065)', async () => {
  const h = makeHarness('- 2026-01-01 PR #1234 pending\n- 2026-01-02 Fact: the build uses pnpm\n')
  h.chats.push(
    { sessionId: 'a', spokenAt: 150, lines: FACTS.slice(0, 2) },
    { sessionId: 'b', spokenAt: 250, lines: FACTS.slice(2, 4) }
  )
  h.seed({
    runs: [],
    through: 100,
    pausedDraft: { from: 100, until: 200, sessionIds: ['a'] },
    pendingChats: { until: 250, sessionIds: ['b'], pilot: true }
  })
  // Selected as a whole-file run (so it reads the draft); the marker turns on while it waits.
  h.setPilot(false)
  h.flipDuringWait(true)
  await h.run()
  // The run settled on pilot, re-read pilot's own window, and applied its ops: the draft it had
  // selected stays for a later whole-file run rather than being cleared by a window never read.
  const state = h.state()
  // Settled on pilot: pilot's own pending window (until 250) advanced the cursor, its status
  // line moved, and the whole-file draft it had selected was never read, so it stays for later.
  expect(state?.through).toBe(250)
  expect(state?.pausedDraft).toEqual({ from: 100, until: 200, sessionIds: ['a'] })
  expect(h.file()).not.toContain('the build uses pnpm')
})
