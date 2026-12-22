import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotItemStatus } from '../../shared/bots/bot-items'
import { BotItemsStore } from './bot-items-store'

const BOT = { kind: 'bot', botId: 'bot', chatId: 'home' } as const
const OTHER_BOT = { kind: 'bot', botId: 'other', chatId: 'other-home' } as const
const OWNER = { kind: 'owner' } as const
const NOW = Date.UTC(2026, 11, 23)
const DAY = 86_400_000
const MONDAY = NOW + 5 * DAY

describe('a bot snoozing its item', () => {
  let store: BotItemsStore
  beforeEach(() => {
    store = BotItemsStore.open(':memory:')
  })
  afterEach(() => store.dispose())

  function add(status: BotItemStatus = 'working'): string {
    const source = { kind: 'home', title: null } as const
    const item = { ownerBotId: 'bot', chatId: 'home', source, title: 'Ship it', links: [] }
    const { uid } = store.add({ ...item, status: 'working' }, BOT, NOW)
    if (status !== 'working') {
      store.set(uid, { status, comment: 'Which one?' }, BOT, NOW)
    }
    return uid
  }

  const newest = (uid: string) => store.eventsBefore(uid, 0, 1)[0]

  function expectNoChange(uid: string, until: number | null): void {
    const { version } = store.get(uid)!
    expect(store.snooze(uid, until, BOT, undefined, NOW)).toMatchObject({ unchanged: true })
    expect(store.get(uid)?.version).toBe(version)
  }

  it('records the bot as the author, owes no mail, and comes back when the bot asks', () => {
    const uid = add()
    store.snooze(uid, MONDAY, { ...BOT, chatId: 'another-chat' }, undefined, NOW)
    expect(store.get(uid)).toMatchObject({ status: 'working', snoozedUntil: MONDAY })
    expect(newest(uid)).toMatchObject({
      kind: 'snoozed',
      actor: { kind: 'bot', botId: 'bot' },
      data: { until: MONDAY }
    })
    expect(store.owedMail(0).mails).toEqual([])

    store.set(uid, { status: 'needs_you', comment: 'Which one?' }, BOT, NOW + DAY)
    expect(store.get(uid)?.snoozedUntil).toBeNull()
  })

  it('changes and clears a snooze the owner set', () => {
    const uid = add()
    const ownerSnoozes = (until: number) =>
      store.ownerSnooze({ items: [{ uid, othersLastEventId: 999 }], until }, OWNER, NOW)
    ownerSnoozes(NOW + DAY)
    store.snooze(uid, MONDAY, BOT, undefined, NOW)
    expect(store.get(uid)?.snoozedUntil).toBe(MONDAY)
    expectNoChange(uid, MONDAY)
    ownerSnoozes(NOW + DAY)
    store.snooze(uid, null, BOT, undefined, NOW)
    expect(store.get(uid)?.snoozedUntil).toBeNull()
    expectNoChange(uid, null)
    expect(newest(uid)).toMatchObject({ kind: 'unsnoozed', actor: { kind: 'bot' } })
  })

  it('ends the snooze when the bot assigns the item to its owner', () => {
    const uid = add()
    store.snooze(uid, MONDAY, BOT, undefined, NOW)
    store.reassign(uid, { kind: 'owner' }, BOT, {}, NOW)
    expect(store.get(uid)).toMatchObject({ assigneeKind: 'owner', snoozedUntil: null })
    expect(() => store.snooze(uid, MONDAY, BOT, undefined, NOW)).toThrow(/assigned to your owner/)
    expect(store.get(uid)?.snoozedUntil).toBeNull()
  })

  it('writes nothing for an item or time it refuses', () => {
    const uid = add()
    const version = store.get(uid)!.version
    store.ownerComment(uid, 'Start now.', OWNER, [], NOW)
    const asking = add('needs_you')
    const closed = add()
    store.close(closed, 'done', undefined, BOT, undefined, NOW)
    const uids = [uid, asking, closed]
    const before = uids.map((id) => store.get(id))

    expect(() => store.snooze(uid, MONDAY, BOT, version, NOW)).toThrow(/changed since you looked/)
    expect(() => store.snooze(uid, MONDAY, OTHER_BOT, undefined, NOW)).toThrow(/another bot/)
    expect(() => store.snooze(uid, NOW, BOT, undefined, NOW)).toThrow(/within the next year/)
    expect(() => store.snooze(uid, NOW + 367 * DAY, BOT, undefined, NOW)).toThrow(/next year/)
    expect(() => store.snooze(asking, MONDAY, BOT, undefined, NOW)).toThrow(/Needs you/)
    expect(() => store.snooze(closed, MONDAY, BOT, undefined, NOW)).toThrow(/is done/)
    expect(uids.map((id) => store.get(id))).toEqual(before)
  })
})
