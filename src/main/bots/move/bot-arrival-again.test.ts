import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Store } from '../../persistence/loading-store/store'
import { createSqliteTestStore } from '../../persistence/persistence-test-harness'
import {
  BOT_ID,
  move,
  otherMove,
  chatOf,
  input,
  root,
  waiting,
  textOf,
  start,
  arrive,
  sendHome,
  failSaveOf,
  take,
  type Says
} from './bot-arrival.test-fixture'
import { botMarksHeard, botMarksSaid } from './bot-move-server'

// A bot that moves on its second try, after something came in for it, must be here once and whole.
describe('a second try to bring a bot here', () => {
  it('takes over what an earlier try left here, which then changes nothing more', async () => {
    const first = start()
    const { arrivals } = first
    await arrive(first)
    let again: Promise<unknown> | undefined
    // What the first still does is done before: both write to one folder.
    await arrivals.keepHome(move, 2, async (folder) => {
      again = arrivals.arrive(otherMove, input)
      await new Promise((resolve) => setImmediate(resolve))
      mkdirSync(folder)
      writeFileSync(join(folder, 'SOUL.md'), 'I am Scout')
    })
    expect(await again).toEqual({ answer: 'absent', copy: 2 })
    await expect(sendHome(first, 3, 'I am late')).rejects.toThrow('bot_move_changed')
    expect(await arrivals.cancel(move)).toBe('cancelled')
    expect(waiting()).toHaveLength(1)
    expect(await arrivals.open(otherMove)).toBe('arrived')
    expect(first.live()).toEqual([[BOT_ID, 'Scout']])
    expect(textOf('bots', 'scout', 'SOUL.md')).toBe('I am Scout')
  })

  // Two rows for one folder: the end of one took the files of the bot that the cloud had given to the other.
  it.each([1, 2])(
    'owns the folder alone when write %i does not reach the disk',
    async (failing) => {
      const here = start()
      await arrive(here)
      const flush = here.store.flushPendingOrThrowAsync
      let writes = 0
      vi.spyOn(here.store, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
        if (++writes === failing) {
          throw new Error('disk full')
        }
        return flush(...args)
      })
      await here.arrivals.arrive(otherMove, input).catch(() => {})
      expect(here.store.parts.bots.getBotArrivals()).toHaveLength(1)
    }
  )

  it('keeps the files that another try still names when an earlier one ends', async () => {
    const here = start()
    await arrive(here)
    const { bots } = here.store.parts
    const row = bots.getBotOfferRow('botArrival', move.moveId)!
    bots.saveBotOfferRow('botArrival', otherMove.moveId, { ...row, move: otherMove })
    expect(await here.arrivals.cancel(move)).toBe('cancelled')
    expect(await here.arrivals.open(otherMove)).toBe('arrived')
    expect(textOf('bots', 'scout', 'SOUL.md')).toBe('I am Scout')
  })

  // The first computer could then still give it old sign-ins, and its old chats would be here beside the new ones.
  it('changes nothing in a bot that went on and came back with another move', async () => {
    const here = start()
    const { bots } = here.store.parts
    const installed = vi.spyOn(here.deps, 'installArrivedChat')
    installed.mockRejectedValue(new Error('no agent'))
    await arrive(here)
    await here.arrivals.keepChat(move.moveId, chatOf('old'), take)
    expect(await here.arrivals.open(move)).toBe('arrived')
    const row = () => bots.getBotOfferRow('botArrival', move.moveId)
    expect(row()).toMatchObject({ chats: [{ sessionId: 'old' }] })
    here.store.removeBot(here.store.getBots()[0]!)
    bots.saveBotOfferRow('botArrival', move.moveId, { ...row()!, left: true })
    installed.mockClear()
    await here.arrivals.arrive(otherMove, input)
    await here.arrivals.keepHome(otherMove, 1, async (folder) => void mkdirSync(folder))
    expect(await here.arrivals.open(otherMove)).toBe('arrived')
    await here.arrivals.resume()
    expect(installed).not.toHaveBeenCalled()
    expect(row()).toEqual({ move, state: 'arrived', left: true })
    expect([here.live(), waiting()]).toEqual([[[BOT_ID, 'Scout']], []])
  })

  // Started again right then, this computer would name the bot as deleted, hear its new mark, and delete it.
  it('is not deleted by the note of its last stay when Orca stops as the cloud gives it', async () => {
    const disk = join(root, 'as-it-stopped')
    const note = { account: 'ada', mark: '', deleted: true } as const
    const here = start((step) => {
      if (step === 'take') {
        mkdirSync(disk)
        for (const { name } of readdirSync(root, { withFileTypes: true }).filter((e) =>
          e.isFile()
        )) {
          copyFileSync(join(root, name), join(disk, name))
        }
      }
      return null
    })
    here.store.parts.bots.saveBotOfferRow('botMark', BOT_ID, note)
    await here.store.flushPendingOrThrowAsync()
    await arrive(here)
    const late = botMarksSaid(here.store, 'ada')
    expect(late.deleted).toEqual({ [BOT_ID]: '' })
    failSaveOf(here.store, 'arriving')
    await expect(here.arrivals.take(move)).rejects.toThrow('disk full')
    expect(here.store.parts.bots.getBotOfferRow('botMark', BOT_ID)).toEqual(note)
    expect(await here.arrivals.take(move)).toBe('absent')
    const stopped = createSqliteTestStore(Store, { dataFile: join(disk, 'orca-data.json') })
    for (const store of [here.store, stopped]) {
      expect(store.parts.bots.getBotOfferRow('botArrival', move.moveId)?.asked).toBe(true)
      // The answer to a list from before names the mark of the new stay.
      botMarksHeard(store, 'ada', late, { ...late, marks: { [BOT_ID]: 'm2' } })
      expect(botMarksSaid(store, 'ada')).toEqual({})
    }
  })

  // Each try sends its chats under new names, so a bot that many write to would fill the disk.
  it('keeps no chat of the try before', async () => {
    const here = start()
    await arrive(here)
    await here.arrivals.keepChat(move.moveId, chatOf('one'), take)
    await here.arrivals.arrive(otherMove, input)
    await here.arrivals.keepChat(otherMove.moveId, chatOf('one', 'again'), take)
    expect(readdirSync(join(root, 'arriving-bots', waiting()[0]!, 'chats'))).toEqual(['again'])
  })

  // The old computer called the first one off at the cloud, whose answer to this one was lost.
  it('begins once the cloud says what became of the first, and not before', async () => {
    let answer: ReturnType<Says> = null
    const here = start(() => answer)
    await arrive(here)
    expect(await here.arrivals.take(move)).toBe('absent')
    await expect(here.arrivals.arrive(otherMove, input)).rejects.toThrow('bot_move_unreachable')
    answer = { state: 'open', here: false }
    await expect(here.arrivals.arrive(otherMove, input)).rejects.toThrow('bot_move_busy')
    answer = { state: 'cancelled', here: false }
    expect(await here.arrivals.arrive(otherMove, input)).toEqual({ answer: 'absent' })
    expect(waiting()).toEqual([])
    await here.arrivals.keepHome(otherMove, 1, async (folder) => void mkdirSync(folder))
    answer = { state: 'taken', here: true }
    expect(await here.arrivals.take(otherMove)).toBe('arrived')
    expect(here.live()).toEqual([[BOT_ID, 'Scout']])
  })

  it('does not begin when the cloud had given the bot to the first', async () => {
    let answer: ReturnType<Says> = null
    const here = start(() => answer)
    await arrive(here)
    expect(await here.arrivals.take(move)).toBe('absent')
    answer = { state: 'taken', here: true }
    await expect(here.arrivals.arrive(otherMove, input)).rejects.toThrow('bot_move_bot_exists')
    expect(here.live()).toEqual([[BOT_ID, 'Scout']])
  })
})
