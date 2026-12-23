// Generated orders of a topic's events, checked against what must hold in every one of them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { cleanupTopicHarness, type TopicHarnessTracker } from './__tests__/lark-topic-test-harness'
import { createTurnWorld } from './__tests__/lark-turn-world'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const LIMIT = { category: 'usage_limit', usageLimit: { resetsAt: 1_700_000_900_000 } }
const ROUNDS = 8
const TOPICS = 30
const ACTIONS = 16
const RESTART_AT = 7

type World = Awaited<ReturnType<typeof createTurnWorld>>

function randomFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** A chat as Orca runs it: a message joins the running turn or waits, and turns run one at a time. */
function simulate(world: World, name: string, seed: number) {
  const next = randomFrom(seed)
  const chance = (p: number) => next() < p
  const t = world.topic(name)
  const log: string[] = []
  const waiting: { id: string; mention: boolean }[] = []
  const said: string[] = []
  const turns: { dates: number[]; mention: boolean; steps: number }[] = []
  const lateEnds: (() => void)[] = []
  let running: { at: number; ids: string[]; mention: boolean } | null = null
  let count = 0
  let at = 100

  const start = (ids: string[], mention: boolean) => {
    at += 10
    running = { at, ids, mention }
    turns.push({ dates: [at], mention, steps: 0 })
    log.push(`start ${at} ${ids.join('+')}`)
    // As in the app, a start names its message only when it can tell which one it is.
    t.start(at, ids.length === 1 && chance(0.5) ? ids[0] : undefined)
    // An earlier turn's end may be read only after the next one began.
    lateEnds.splice(0).forEach((end) => end())
  }
  const begin = () => {
    if (running || waiting.length === 0) {
      return
    }
    const taken = waiting.splice(0, chance(0.3) ? waiting.length : 1)
    start(
      taken.map((m) => m.id),
      taken.some((m) => m.mention)
    )
  }
  const message = async () => {
    const id = `om_${name}_${++count}`
    const mention = chance(0.3)
    log.push(`${mention ? 'mention' : 'message'} ${id}`)
    await t.send(id, mention)
    if (running && chance(0.5)) {
      log.push('joins')
      running.ids.push(id)
      running.mention ||= mention
      turns.at(-1)!.mention ||= mention
      if (chance(0.4)) {
        // As the app does at times when a message joins: the same turn, told under a new date.
        at += 10
        running.at = at
        turns.at(-1)!.dates.push(at)
        log.push(`dated ${at}`)
        t.start(at)
      }
    } else {
      waiting.push({ id, mention })
    }
  }
  const step = () => {
    if (running) {
      turns.at(-1)!.steps += 1
      log.push('step')
      if (chance(0.25)) {
        t.ask(`p_${name}_${at}_${turns.at(-1)!.steps}`)
      } else {
        t.step(at, `Step ${turns.at(-1)!.steps}`)
      }
    }
  }
  const end = () => {
    if (!running) {
      return
    }
    const turn = running
    running = null
    const roll = next()
    const ended = (more: object) => {
      const tell = () => t.ended(turn.at, more)
      const late = waiting.length > 0 && chance(0.5)
      log.push(late ? 'ends late' : 'ends')
      void (late ? lateEnds.push(tell) : tell())
    }
    if (roll < 0.12) {
      log.push('paused')
      t.pause(turn.ids)
      t.ended(turn.at, { stopReason: 'failure', failure: LIMIT, resumes: true })
      start(turn.ids, turn.mention)
      return
    }
    if (roll < 0.45) {
      log.push('silent')
      t.answer(turn.ids, { outcome: 'quiet' }, turn.at)
      ended({})
    } else if (roll < 0.55) {
      log.push('failed')
      said.push(`Failed ${name} ${turn.at}`)
      t.answer(turn.ids, { outcome: 'answered', prose: said.at(-1)! }, turn.at)
      ended({ stopReason: 'failure' })
    } else {
      said.push(`Answer ${name} ${turn.at}.`)
      t.answer(turn.ids, { outcome: 'answered', prose: said.at(-1)! }, turn.at)
      ended({})
    }
  }
  return {
    log,
    t,
    act: async () => {
      const roll = next()
      if (roll < 0.35 || count === 0) {
        await message()
        begin()
      } else if (roll < 0.75) {
        step()
      } else {
        end()
        begin()
      }
      if (chance(0.4)) {
        await world.settle()
      }
    },
    finish: async () => {
      while (running || waiting.length > 0) {
        end()
        begin()
        await world.settle()
      }
      lateEnds.splice(0).forEach((tell) => tell())
    },
    now: () => (running ? [{ externalId: t.externalId, turnId: running.at }] : []),
    check: () => {
      const cards = t.cards()
      const own = cards.flatMap((card) => (card.turnId ? [Number(card.turnId)] : []))
      const context = `seed ${seed}: ${log.join(', ')}\n${JSON.stringify(
        cards.map((card) => ({ ...card, shown: /"summary":{[^}]*}/.exec(card.shown)?.[0] })),
        null,
        1
      )}`
      for (const { dates, steps } of turns) {
        const shown = own.filter((turnId) => dates.includes(turnId)).length
        expect(
          shown,
          `two cards for one turn, or one without a step\n${context}`
        ).toBeLessThanOrEqual(Math.min(steps, 1))
      }
      expect(
        cards.filter((card) => card.working && !card.deleted),
        `left on working\n${context}`
      ).toEqual([])
      const due = turns.filter((turn) => turn.mention || turn.steps > 0).length
      expect(
        cards.filter((card) => !card.deleted).length,
        `more cards than turns that show one\n${context}`
      ).toBeLessThanOrEqual(due)
      for (const words of said) {
        expect(t.replies(words), `${words}\n${context}`).toBe(1)
      }
      return own.length
    }
  }
}

describe('the cards of a Lark topic, whatever order its events come in', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    await cleanupTopicHarness(tracker)
  })

  // Hundreds of topics through a real service and HTTP server: about 12 s here, slower in CI.
  it(`has at most one card a turn, none left on "working" and every answer once (${ROUNDS * TOPICS} orders)`, async () => {
    let cards = 0
    for (let round = 0; round < ROUNDS; round += 1) {
      const world = await createTurnWorld(tracker)
      const next = randomFrom(round + 1)
      const topics = Array.from({ length: TOPICS }, (_, i) =>
        simulate(world, `r${round}t${i}`, round * 1_000 + i + 1)
      )
      for (let turn = 0; turn < ACTIONS; turn += 1) {
        // After the restart: a card lost before one is known only from the turn's next step.
        if (turn > RESTART_AT && next() < 0.5) {
          world.faults.push('lost', 'lost', 'lost')
        }
        await Promise.all(topics.map((topic) => topic.act()))
        if (turn === RESTART_AT) {
          await world.settle()
          await world.settle()
          topics.forEach((topic) => topic.log.push('restart'))
          await world.restart(topics.flatMap((topic) => topic.now()))
        }
      }
      world.faults.length = 0
      await Promise.all(topics.map((topic) => topic.finish()))
      await vi.waitFor(() => topics.forEach((topic) => topic.check()), { timeout: 3_000 })
      cards += topics.reduce((sum, topic) => sum + topic.check(), 0)
      await cleanupTopicHarness(tracker)
    }
    // The orders do reach the case they are for.
    expect(cards).toBeGreaterThan(ROUNDS * TOPICS)
  }, 60_000)
})
