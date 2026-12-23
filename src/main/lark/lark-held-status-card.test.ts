import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { cleanupTopicHarness, type TopicHarnessTracker } from './__tests__/lark-topic-test-harness'
import { createTurnWorld } from './__tests__/lark-turn-world'
import { LarkApiError } from './lark-http-transport'
import { LarkRestClient } from './lark-rest-client'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const LIMIT = { category: 'usage_limit', usageLimit: { resetsAt: 1_700_000_900_000 } }

const larkError = (httpStatus: number, code: number | null) =>
  new LarkApiError({ httpStatus, code, apiMessage: 'no', path: '/messages' })

describe('a Lark group turn nobody @mentioned the assistant for (real service)', () => {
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
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    await cleanupTopicHarness(tracker)
  })

  const world = async () => {
    const w = await createTurnWorld(tracker)
    return { ...w, t: w.topic('alpha'), direct: w.topic('ada', true) }
  }
  const until = (check: () => void) => vi.waitFor(check, { timeout: 4_000 })

  it('leaves nothing in the chat when the turn stays silent', async () => {
    const { t, server, settle } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.answer(['om_1'], { outcome: 'quiet' }, 1)
    t.ended(1)
    await until(() => expect(server.deletedReactions.map((r) => r.messageId)).toContain('om_1'))
    await settle()
    expect(t.ops()).toEqual([])
  })

  it.each([
    ['without a mention', 'quiet', 'Done'],
    ['with a mention', 'quiet', 'Done'],
    ['in a direct chat', 'quiet', 'Done'],
    ['while the card is being posted', 'quiet', 'Done'],
    ['while Orca is closed', 'quiet', 'Done'],
    ['answered with other messages', 'unattributed', 'Done'],
    ['taken back by a Stop before it', 'stop_covered', 'Stopped']
  ])(
    'folds the card of a turn that ends without an answer after a step (%s)',
    async (when, outcome, title) => {
      const w = await world()
      const t = when === 'in a direct chat' ? w.direct : w.t
      await t.send('om_1', when === 'with a mention')
      t.start(1, ['om_1'])
      const gate = Promise.withResolvers<void>()
      if (when === 'while the card is being posted') {
        w.faults.push(gate.promise)
      }
      t.step(1, 'Reading notes')
      await until(() => expect(t.cards()).toMatchObject([{ working: true }]))
      if (when === 'while Orca is closed') {
        const filledAt = 1_800_000_900_000
        t.rows()[0]!.fill = { outcome: 'quiet', answerDeliveryId: 'om_1', filledAt }
        await w.restart([])
      } else {
        t.answer(['om_1'], { outcome }, 1)
        t.ended(1)
      }
      gate.resolve()
      await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
      expect(t.cards()[0]?.shown).toContain(`"content":"${title}`)
      await w.settle()
      expect(t.ops().filter((op) => op.kind !== 'patch')).toHaveLength(1)
    }
  )

  it('removes the card of a silent turn when Lark refuses to fold it', async () => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    vi.spyOn(LarkRestClient.prototype, 'patchCardMessage').mockRejectedValue(larkError(400, 230099))
    t.answer(['om_1'], { outcome: 'quiet' }, 1)
    t.ended(1)
    await until(() => expect(t.cards()).toMatchObject([{ deleted: true }]))
  })

  it('folds the card of a silent turn once Lark is back', async () => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    const away = larkError(502, null)
    const fold = vi.spyOn(LarkRestClient.prototype, 'patchCardMessage').mockRejectedValue(away)
    const remove = vi.spyOn(LarkRestClient.prototype, 'deleteMessage').mockRejectedValue(away)
    t.answer(['om_1'], { outcome: 'quiet' }, 1)
    t.ended(1)
    await until(() => expect(remove).toHaveBeenCalled())
    fold.mockRestore()
    remove.mockRestore()
    await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
  })

  it('folds the lost card of a silent turn once Lark is back', async () => {
    const { t, faults } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    faults.push('lost', 'failed', 'failed')
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    t.answer(['om_1'], { outcome: 'quiet' }, 1)
    t.ended(1)
    await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
    expect(faults).toEqual([])
  })

  it('shows one card from the first step on and folds it for the answer, its own message', async () => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'Reading notes')
    t.step(1, 'Running tests')
    await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
    t.answer(['om_1'], { outcome: 'answered', prose: 'All pass.' }, 1)
    t.ended(1)
    await until(() => expect(t.cards()[0]?.working).toBe(false))
    await until(() => expect(t.replies('All pass.')).toBe(1))
    expect(t.cards()).toHaveLength(1)
    expect(t.cards()[0]).toMatchObject({ deleted: false, turnId: '1' })
  })

  it('changes the icon of a card first shown at a step when only the kind of step changes', async () => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'pnpm test', true)
    await until(() => expect(t.cards()).toHaveLength(1))
    const icon = () => /"token":"([a-z-]+_outlined)"/.exec(t.cards()[0]!.shown)?.[1]
    expect(icon()).toBe('code_outlined')
    t.step(1, 'pnpm test')
    await until(() => expect(icon()).toBe('time_outlined'))
    expect(t.cards()).toMatchObject([{ working: true, deleted: false }])
  })

  it('shows progress that arrives while the card is being posted', async () => {
    const { t, faults } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    const gate = Promise.withResolvers<void>()
    faults.push(gate.promise)
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    t.step(1, 'Running tests')
    gate.resolve()
    await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
    expect(t.cards()).toHaveLength(1)
  })

  it.each([
    ['the next step', true],
    ['the answer', false]
  ])(
    'finds a card whose post got no answer again at %s, without a second one',
    async (_n, step) => {
      const { t, faults } = await world()
      await t.send('om_1')
      t.start(1, ['om_1'])
      faults.push('lost')
      t.step(1, 'Reading notes')
      await until(() => expect(t.cards()).toHaveLength(1))
      if (step) {
        t.step(1, 'Running tests')
        await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
      }
      t.answer(['om_1'], { outcome: 'answered', prose: 'Done it.' }, 1)
      t.ended(1)
      await until(() => expect(t.replies('Done it.')).toBe(1))
      expect(t.cards()).toMatchObject([{ working: false, deleted: false }])
    }
  )

  it('posts a question only after the card', async () => {
    const { t, faults } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    const gate = Promise.withResolvers<void>()
    faults.push(gate.promise)
    t.ask('p1')
    await until(() => expect(t.cards()).toHaveLength(1))
    expect(t.replies('Which colour, p1?')).toBe(0)
    gate.resolve()
    await until(() => expect(t.replies('Which colour, p1?')).toBe(1))
  })

  it.each([false, true])('says a failure and a usage limit (card shown: %s)', async (step) => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    if (step) {
      t.step(1, 'Reading notes')
    }
    t.answer(['om_1'], { outcome: 'failed', failure: LIMIT }, 1)
    t.ended(1, { stopReason: 'failure', failure: LIMIT })
    await until(() => expect(t.replies('is out of usage until')).toBe(1))
    expect(t.replies('continues')).toBe(0)
    expect(t.cards().some((card) => card.working)).toBe(false)
  })

  it.each([false, true])('says a turn paused, then still answers (card: %s)', async (step) => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    if (step) {
      t.step(1, 'Reading notes')
    }
    t.pause(['om_1'])
    t.ended(1, { stopReason: 'failure', failure: LIMIT, resumes: true, paused: true })
    await until(() => expect(t.replies('Usage limit reached. Scout continues at')).toBe(1))
    expect(t.cards().some((card) => card.working)).toBe(false)
    t.start(5, ['om_1'])
    t.step(5, 'Running tests')
    await until(() => expect(t.cards().at(-1)).toMatchObject({ turnId: '5', working: true }))
    t.answer(['om_1'], { outcome: 'answered', prose: 'Here it is.' }, 5)
    t.ended(5)
    await until(() => expect(t.replies('Here it is.')).toBe(1))
    expect(t.cards().some((card) => card.working)).toBe(false)
  })

  it('shows the card at once when a mention joins, one card for both messages', async () => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    await t.send('om_2', true)
    await until(() => expect(t.cards()).toHaveLength(1))
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()[0]?.shown).toContain('Reading notes'))
    t.answer(['om_1', 'om_2'], { outcome: 'answered', prose: 'Summary.' }, 1)
    t.ended(1)
    await until(() => expect(t.replies('Summary.')).toBe(1))
    expect(t.cards()).toMatchObject([{ working: false, deleted: false }])
  })

  it('keeps one card when a message joins the turn and Orca dates the turn anew', async () => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    await t.send('om_2')
    t.start(7)
    t.step(7, 'Running tests')
    await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
    t.answer(['om_1', 'om_2'], { outcome: 'answered', prose: 'Both done.' }, 7)
    t.ended(7)
    await until(() => expect(t.replies('Both done.')).toBe(1))
    expect(t.cards()).toMatchObject([{ working: false, deleted: false }])
  })

  it('a mention waiting behind a silent turn keeps its card, and its progress, for its own turn', async () => {
    const { t, settle } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    await t.send('om_2', true)
    await until(() => expect(t.cards()).toHaveLength(1))
    t.answer(['om_1'], { outcome: 'quiet' }, 1)
    t.start(2, ['om_2'])
    t.ended(1)
    await settle()
    t.step(2, 'Running tests')
    await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
    expect(t.cards()).toMatchObject([{ working: true, deleted: false }])
    t.answer(['om_2'], { outcome: 'answered', prose: 'Second.' }, 2)
    t.ended(2)
    await until(() => expect(t.cards()[0]?.working).toBe(false))
  })

  it("a message without a mention behind a mentioned one gets none of its card, nor does a late end touch the second turn's", async () => {
    const { t, settle } = await world()
    await t.send('om_1', true)
    t.start(1, ['om_1'])
    await t.send('om_2')
    t.answer(['om_1'], { outcome: 'answered', prose: 'First.' }, 1)
    t.start(2, ['om_2'])
    await until(() => expect(t.replies('First.')).toBe(1))
    t.step(2, 'Running tests')
    await until(() => expect(t.cards()).toHaveLength(2))
    t.ended(1)
    await settle()
    expect(t.cards()).toMatchObject([
      { working: false, deleted: false },
      { working: true, turnId: '2' }
    ])
    t.step(2, 'Writing it up')
    await until(() => expect(t.cards()[1]?.shown).toContain('Writing it up'))
    t.answer(['om_2'], { outcome: 'answered', prose: 'Second.' }, 2)
    t.ended(2)
    await until(() => expect(t.cards()[1]?.working).toBe(false))
  })

  it('stops the turn its card belongs to, and says a turn stopped in Orca before any card', async () => {
    const { t, cancel } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.answer(['om_1'], { outcome: 'cancelled' }, 1)
    t.ended(1, { stopReason: 'cancellation' })
    await until(() => expect(t.replies('Stopped')).toBe(1))
    await t.send('om_2')
    t.start(2, ['om_2'])
    t.step(2, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    await t.stop(t.cards()[0]!.id, 2)
    expect(cancel.mock.calls.at(-1)?.[3]).toBe(2)
    t.answer(['om_2'], { outcome: 'cancelled' }, 2)
    t.ended(2, { stopReason: 'cancellation' })
    await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
  })

  it.each(['before the card', 'during the post', 'after it'])(
    'one card and the answer when Orca restarts %s',
    async (when) => {
      const { t, faults, restart } = await world()
      await t.send('om_1')
      t.start(1, ['om_1'])
      const gate = Promise.withResolvers<void>()
      if (when === 'during the post') {
        faults.push(gate.promise)
      }
      if (when !== 'before the card') {
        t.step(1, 'Reading notes')
        await until(() => expect(t.cards()).toHaveLength(1))
      }
      await restart([t.running()])
      gate.resolve()
      t.step(1, 'Running tests')
      if (when !== 'after it') {
        await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
      }
      t.answer(['om_1'], { outcome: 'answered', prose: 'Green.' }, 1)
      t.ended(1)
      await until(() => expect(t.replies('Green.')).toBe(1))
      await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
    }
  )

  it.each(['mention', 'direct chat', 'mention, after a restart'])(
    'closes the card of a paused turn, with one notice (%s)',
    async (kind) => {
      const w = await world()
      const t = kind === 'direct chat' ? w.direct : w.t
      await t.send('om_1', true)
      t.start(1, ['om_1'])
      t.step(1, 'Reading notes')
      await until(() => expect(t.cards()).toMatchObject([{ working: true }]))
      if (kind.endsWith('restart')) {
        await w.restart([t.running()])
      }
      t.pause(['om_1'])
      t.ended(1, { stopReason: 'failure', failure: LIMIT, paused: true })
      await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
      await until(() => expect(t.replies('Usage limit reached. Scout continues')).toBe(1))
      await t.send('om_2', true)
      t.start(2, ['om_2'])
      t.answer(['om_2'], { outcome: 'failed', failure: LIMIT }, 2)
      t.ended(2, { stopReason: 'failure', failure: LIMIT })
      await until(() => expect(t.replies('is out of usage until')).toBe(1))
      await w.settle()
      expect(t.replies('continues')).toBe(1)
    }
  )

  it('keeps the card a mention joined when the turn before it pauses', async () => {
    const { t, settle } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    await t.send('om_2', true)
    t.pause(['om_1'])
    t.ended(1, { stopReason: 'failure', failure: LIMIT, paused: true })
    await until(() => expect(t.replies('continues')).toBe(1))
    await settle()
    expect(t.cards()).toMatchObject([{ working: true, deleted: false }])
    t.start(2, ['om_2'])
    t.step(2, 'Running tests')
    await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
    t.answer(['om_2'], { outcome: 'answered', prose: 'Second.' }, 2)
    t.ended(2)
    await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
  })

  it("a late step of an ended turn opens no card, and takes no later turn's card or Stop", async () => {
    const { t, settle, cancel } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.answer(['om_1'], { outcome: 'quiet' }, 1)
    t.ended(1)
    await t.send('om_2')
    t.step(1, 'Too late')
    await settle()
    expect(t.cards()).toEqual([])
    t.start(2, ['om_2'])
    t.step(1, 'Too late')
    await settle()
    expect(t.cards()).toEqual([])
    t.step(2, 'Running tests')
    await until(() => expect(t.cards()).toHaveLength(1))
    t.step(1, 'Too late')
    await settle()
    expect(t.cards()).toMatchObject([{ turnId: '2', working: true }])
    expect(t.cards()[0]?.shown).not.toContain('Too late')
    await t.stop(t.cards()[0]!.id, 2)
    expect(cancel.mock.calls.at(-1)?.[3]).toBe(2)
  })

  it('a late step of a paused turn opens no card for the turn that goes on with it', async () => {
    const { t, settle } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.pause(['om_1'])
    t.ended(1, { stopReason: 'failure', failure: LIMIT, paused: true })
    t.start(5, ['om_1'])
    t.step(1, 'Too late')
    await settle()
    expect(t.cards()).toEqual([])
  })

  it('posts no card when the account signs out while its messages are being read', async () => {
    const { t, settle, signOut, outbox } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    await settle()
    const read = Promise.withResolvers<void>()
    vi.spyOn(outbox.journal, 'read').mockImplementationOnce(async () => {
      await read.promise
      return [...outbox.rows]
    })
    t.step(1, 'Reading notes')
    await settle()
    signOut([])
    read.resolve()
    await settle()
    expect(t.cards()).toEqual([])
  })

  it('stops the turn under its newest date after a restart', async () => {
    const { t, cancel, restart, settle } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    t.start(7)
    await restart([t.running()])
    await settle()
    await t.stop(t.cards()[0]!.id, 1)
    expect(cancel.mock.calls.at(-1)?.[3]).toBe(7)
  })

  it('closes a card still being posted when its turn pauses and the next one starts', async () => {
    const { t, faults } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    const gate = Promise.withResolvers<void>()
    faults.push(gate.promise)
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    await t.send('om_2')
    t.pause(['om_1'])
    t.ended(1, { stopReason: 'failure', failure: LIMIT, paused: true })
    t.start(2, ['om_2'])
    gate.resolve()
    await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
    await until(() => expect(t.replies('continues')).toBe(1))
  })

  it.each([true, false])(
    'finds a lost card after a new date and a restart (another step: %s)',
    async (step) => {
      const { t, faults, restart } = await world()
      await t.send('om_1')
      t.start(1, ['om_1'])
      faults.push('lost')
      t.step(1, 'Reading notes')
      await until(() => expect(t.cards()).toHaveLength(1))
      await t.send('om_2')
      t.start(7)
      await restart([t.running()])
      if (step) {
        t.step(7, 'Running tests')
        await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
      }
      t.answer(['om_1', 'om_2'], { outcome: 'answered', prose: 'Both done.' }, 7)
      t.ended(7)
      await until(() => expect(t.replies('Both done.')).toBe(1))
      await until(() => expect(t.cards()).toMatchObject([{ working: false }]))
    }
  )

  it.each(['answer', 'pause', 'unlink'])(
    'closes a lost card once Lark is back, when it was away at the %s too',
    async (end) => {
      const { t, faults, wake } = await world()
      await t.send('om_1')
      t.start(1, ['om_1'])
      faults.push('lost', 'failed', 'failed')
      t.step(1, 'Reading notes')
      await until(() => expect(t.cards()).toHaveLength(1))
      if (end === 'answer') {
        t.answer(['om_1'], { outcome: 'answered', prose: 'Done it.' }, 1)
        t.ended(1)
        await until(() => expect(t.replies('Done it.')).toBe(1))
      } else if (end === 'pause') {
        t.pause(['om_1'])
        t.ended(1, { stopReason: 'failure', failure: LIMIT, paused: true })
      } else {
        t.emit({ kind: 'unlinked' })
        await until(() => expect(faults).toHaveLength(1))
        wake()
      }
      await until(() => expect(t.cards().some((card) => card.working && !card.deleted)).toBe(false))
      expect(t.cards()).toHaveLength(1)
    }
  )

  it('shows nothing for a step still waiting when the account signs out, or after an unlink', async () => {
    const { t, settle, signOut } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    t.step(1, 'Reading notes')
    signOut([])
    await settle()
    expect(t.cards()).toEqual([])
    t.emit({ kind: 'unlinked' })
    t.step(1, 'Running tests')
    await settle()
    expect(t.cards()).toEqual([])
  })

  it('shows a card for a message sent into a turn typed in Orca', async () => {
    const { t } = await world()
    await t.send('om_1')
    t.start(1, [])
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toMatchObject([{ working: true }]))
    t.answer(['om_1'], { outcome: 'answered', prose: 'Here.' }, 1)
    t.ended(1)
    await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
  })

  it.each([false, true])(
    'shows progress on a message its turn does not name, sent into a leftover turn (mention: %s)',
    async (mention) => {
      const { t } = await world()
      await t.send('om_1')
      t.start(1, ['om_1'])
      t.answer(['om_1'], { outcome: 'cancelled' }, 1)
      t.ended(1, { stopReason: 'cancellation' })
      await until(() => expect(t.replies('Stopped')).toBe(1))
      await t.send('om_2', mention)
      t.start(2, ['om_1'])
      t.step(2, 'Reading notes')
      await until(() => expect(t.cards()[0]?.shown).toContain('Reading notes'))
      t.answer(['om_2'], { outcome: 'answered', prose: 'Here.' }, 2)
      t.ended(2)
      await until(() => expect(t.replies('Here.')).toBe(1))
      await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
    }
  )

  it('one card when a mention comes while the first step is about to post it', async () => {
    const { t, outbox, settle } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    const gate = Promise.withResolvers<void>()
    const read = outbox.journal.read.bind(outbox.journal)
    vi.spyOn(outbox.journal, 'read').mockImplementation(async (...args) => {
      await gate.promise
      return read(...args)
    })
    t.step(1, 'Reading notes')
    const sent = t.send('om_2', true)
    await settle()
    gate.resolve()
    await sent
    t.answer(['om_1', 'om_2'], { outcome: 'answered', prose: 'Both.' }, 1)
    t.ended(1)
    await until(() => expect(t.replies('Both.')).toBe(1))
    await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
  })

  it.each(['accepted', 'refused'] as const)(
    'one card when the first step comes before the chat has %s a mention',
    async (outcome) => {
      const { t, seam } = await world()
      await t.send('om_1')
      t.start(1, ['om_1'])
      const gate = Promise.withResolvers<void>()
      const send = seam.send.bind(seam)
      vi.spyOn(seam, 'send').mockImplementationOnce(async (...args) => {
        await gate.promise
        return outcome === 'accepted' ? send(...args) : { outcome, reason: 'agent_not_reachable' }
      })
      const sent = t.send('om_2', true).catch(() => undefined)
      await until(() => expect(t.cards()).toHaveLength(1))
      t.step(1, 'Reading notes')
      await until(() => expect(t.cards()[0]?.shown).toContain('Reading notes'))
      gate.resolve()
      await sent
      t.step(1, 'Running tests')
      await until(() => expect(t.cards()[0]?.shown).toContain('Running tests'))
      const answered = outcome === 'accepted' ? ['om_1', 'om_2'] : ['om_1']
      t.answer(answered, { outcome: 'answered', prose: 'Done it.' }, 1)
      t.ended(1)
      await until(() => expect(t.replies('Done it.')).toBe(1))
      await until(() => expect(t.cards()).toMatchObject([{ working: false, deleted: false }]))
    }
  )

  it('settles an end before what comes right after it, however slow the card', async () => {
    const { t, faults } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    const gate = Promise.withResolvers<void>()
    faults.push(gate.promise)
    t.step(1, 'Reading notes')
    await until(() => expect(t.cards()).toHaveLength(1))
    t.pause(['om_1'])
    t.ended(1, { stopReason: 'failure', failure: LIMIT, resumes: true, paused: true })
    t.step(1, 'Too late')
    t.start(5, ['om_1'])
    t.step(5, 'Running tests')
    gate.resolve()
    await until(() =>
      expect(t.cards()).toMatchObject([{ working: false }, { working: true, turnId: '5' }])
    )
    expect(t.ops().some((op) => op.content?.includes('Too late'))).toBe(false)
  })

  it("answers other topics while one topic's card is being posted", async () => {
    const w = await world()
    const other = w.topic('beta')
    await w.t.send('om_1')
    await other.send('om_2')
    w.t.start(1, ['om_1'])
    other.start(1, ['om_2'])
    const gate = Promise.withResolvers<void>()
    w.faults.push(gate.promise)
    w.t.step(1, 'Reading notes')
    await until(() => expect(w.t.cards()).toHaveLength(1))
    w.t.answer(['om_1'], { outcome: 'answered', prose: 'First.' }, 1)
    other.answer(['om_2'], { outcome: 'answered', prose: 'Second.' }, 1)
    await until(() => expect(other.replies('Second.')).toBe(1))
    expect(w.t.replies('First.')).toBe(0)
    gate.resolve()
    await until(() => expect(w.t.replies('First.')).toBe(1))
    await until(() => expect(w.t.cards()).toMatchObject([{ working: false, deleted: false }]))
  })

  it('does not try a card again that Lark refused', async () => {
    const { t, refuse, settle } = await world()
    await t.send('om_1')
    t.start(1, ['om_1'])
    const tries = refuse()
    t.step(1, 'Reading notes')
    await until(() => expect(tries).toHaveBeenCalled())
    await settle()
    const first = tries.mock.calls.length
    t.step(1, 'Running tests')
    await settle()
    expect(tries).toHaveBeenCalledTimes(first)
  })

  it.each([false, true])(
    'closes the card when the chat is deleted mid-turn (mention: %s)',
    async (mention) => {
      const { t } = await world()
      await t.send('om_1', mention)
      t.start(1, ['om_1'])
      t.step(1, 'Reading notes')
      await until(() => expect(t.cards()).toHaveLength(1))
      t.emit({ kind: 'unlinked' })
      await until(() => expect(t.cards()[0]?.working).toBe(false))
    }
  )
})
