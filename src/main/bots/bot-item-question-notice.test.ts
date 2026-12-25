import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/items/bot-item.test-fixture'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
import { RuntimeMobileNotificationController } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import { notifyBotItemQuestion, withdrawBotItemQuestion } from './bot-item-question-notice'
import { BotItemsStore } from './bot-items-store'
import { makeTestBot } from './bot.test-fixture'

const bot = makeTestBot()
const muted = { ...bot, notifications: { ...bot.notifications, needsPermission: false } }
const actor = { kind: 'bot', botId: bot.id, chatId: 'chat-1' } as const

let dir: string
let store: BotItemsStore
let phones: RuntimeMobileNotificationController

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-item-question-'))
  store = BotItemsStore.open(':memory:')
  phones = new RuntimeMobileNotificationController()
  phones.configureDismissalStore(dir)
})

afterEach(async () => {
  await phones.closeDismissals()
  rmSync(dir, { recursive: true, force: true })
})

function ask(uid: string, prompt: string, asker = bot): string {
  const { eventId } = store.set(
    uid,
    { status: 'needs_you', ask: { questions: [{ prompt, options: [] }] } },
    actor
  )
  notifyBotItemQuestion(
    {
      notify: (notice) => phones.dispatchOwnerNotice(notice, getDefaultNotificationSettings()),
      withdrawReplacedQuestion: (itemUid) => withdrawBotItemQuestion(phones, itemUid, true)
    },
    asker,
    makeTestBotItem(1, { uid }),
    store.events(uid, eventId! - 1, 1)
  )
  return `bot-item-ask:${uid}:${eventId}`
}

it('keeps only the newest ask of an item announced while it stays Needs you', () => {
  const [item, other] = ['First', 'Second'].map(
    (title) =>
      store.add(
        {
          ownerBotId: bot.id,
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        actor
      ).uid
  )
  const live = () => phones.liveDeliveries().map((delivery) => delivery.notificationId)

  const otherAsk = ask(other!, 'Unrelated?')
  const first = ask(item!, 'Ship it?')
  expect(live()).toEqual([otherAsk, first])

  const second = ask(item!, 'Ship it on Friday?')
  expect(second).not.toBe(first)
  expect(live()).toEqual([otherAsk, second])

  ask(item!, 'Ship it at all?', muted)
  expect(live()).toEqual([otherAsk])
})
