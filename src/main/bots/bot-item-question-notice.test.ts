import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { BotItem } from '../../shared/bots/bot-items'
import { makeTestBot } from './bot.test-fixture'
import {
  BOT_ITEM_QUESTION_NOTIFICATION_PREFIX,
  notifyBotItemQuestion,
  parseBotItemQuestionNotificationId
} from './bot-item-question-notice'
import { runtimeBotItems } from './runtime-bot-items'
import { botItemsStoreFile } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemEventRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import type { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import type { BotWorkRuntime } from './bot-work-runtime'
import {
  RuntimeMobileNotificationController,
  type MobileNotificationDismissEvent,
  type MobileNotificationDispatchEvent
} from '../runtime/push/notifications/runtime-mobile-notification-controller'

const state = vi.hoisted(() => ({ directory: '' }))

vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => state.directory
}))

const BOT = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'folder-1' })
const BOT_ACTOR = { kind: 'bot', botId: BOT.id, chatId: 'home' } as const
const OWNER_ACTOR = { kind: 'owner' } as const
const SETTINGS = getDefaultSettings('/tmp/test').notifications

const directories: string[] = []
const cleanupFns: (() => Promise<void> | void)[] = []

async function flushAsync(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
}

function makeController(dir: string, options?: { configure?: boolean }) {
  const controller = new RuntimeMobileNotificationController()
  if (options?.configure !== false) {
    controller.configureDismissalStore(dir)
  }
  const sent: MobileNotificationDispatchEvent[] = []
  const dismissed: MobileNotificationDismissEvent[] = []
  controller.onDispatched((event) => {
    if (event.type === 'notification') {
      sent.push(event)
    } else {
      dismissed.push(event)
    }
  })
  cleanupFns.push(() => controller.closeDismissals())
  return { controller, sent, dismissed }
}

function wrapStore(
  store: BotItemsStore,
  hooks?: { viewRows?: BotItemsRemote['viewRows'] }
): BotItemsRemote {
  const remote = {
    viewRows: async (...args: Parameters<BotItemsStore['viewRows']>) =>
      hooks?.viewRows ? hooks.viewRows(...args) : store.viewRows(...args),
    events: async (...args: Parameters<BotItemsStore['events']>) => store.events(...args),
    forgetBot: async (...args: Parameters<BotItemsStore['forgetBot']>) => store.forgetBot(...args),
    owedMail: async () => ({ mails: [], through: null })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests exercise only store read/forget/owedMail paths invoked by BotItemsHost.
  return remote as unknown as BotItemsRemote
}

function makeHost(controller: RuntimeMobileNotificationController, remote: BotItemsRemote) {
  const dbFake = {
    items: () => remote,
    setSlackIntentsEnabledReader: () => {},
    dispose: () => {}
  }
  const host = runtimeBotItems({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeBotItems calls only db.items, db.setSlackIntentsEnabledReader, and db.dispose in these tests.
    db: dbFake as unknown as BotsDbWorkerClient,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no worker/orchestration lookups run during question push reconciliation.
    workRuntime: { getOrchestrationDb: () => null } as unknown as BotWorkRuntime,
    bots: () => [BOT],
    store: () => null,
    notify: () => {},
    sendMail: async () => true,
    orchestrationDb: () => null
  })
  host.setQuestionNotifications(controller)
  cleanupFns.push(() => host.dispose())
  return host
}

type TestBotItemsHost = ReturnType<typeof makeHost>

function askEvent(itemUid: string, id: number): BotItemEventRecord {
  return {
    id,
    itemUid,
    kind: 'status',
    actor: BOT_ACTOR,
    data: { from: 'working', to: 'needs_you' },
    createdAt: Date.now()
  }
}

function sendAskNotice(
  host: TestBotItemsHost,
  controller: RuntimeMobileNotificationController,
  item: { uid: string; number: number; title: string },
  askedId: number,
  bot = BOT
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notifyBotItemQuestion reads only uid, number, title, and optional question.
  const itemView = { uid: item.uid, number: item.number, title: item.title } as BotItem
  notifyBotItemQuestion(
    {
      notify: (notice) => controller.dispatchOwnerNotice(notice, SETTINGS),
      dismissPriorQuestions: (uid, beforeEventId) =>
        host.dismissPriorQuestionNotifications(uid, beforeEventId),
      reconcileItemQuestions: (uid) => host.reconcileQuestionNotifications(uid)
    },
    bot,
    itemView,
    [askEvent(item.uid, askedId)]
  )
}

function addItemWithQuestion(
  store: BotItemsStore,
  options: { structured: boolean; title?: string }
) {
  const { uid } = store.add(
    {
      ownerBotId: BOT.id,
      chatId: 'home',
      source: { kind: 'home', title: null },
      title: options.title ?? 'Confirm deploy',
      status: 'working',
      links: []
    },
    BOT_ACTOR
  )
  const { eventId } = store.set(
    uid,
    options.structured
      ? {
          status: 'needs_you',
          ask: { questions: [{ prompt: 'Ship?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
        }
      : { status: 'needs_you', comment: 'Should I ship this?' },
    BOT_ACTOR
  )
  const record = store.get(uid)!
  return { uid, record, askedId: eventId! }
}

beforeEach(async () => {
  state.directory = await mkdtemp(join(tmpdir(), 'orca-bot-item-q-push-'))
  directories.push(state.directory)
  await writeFile(botItemsStoreFile(state.directory), '')
})

afterEach(async () => {
  while (cleanupFns.length > 0) {
    await cleanupFns.pop()?.()
  }
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('parses canonical bot-item-ask notification ids only', () => {
  expect(parseBotItemQuestionNotificationId('bot-item-ask:item:1:42')).toEqual({
    itemUid: 'item:1',
    askedEventId: 42
  })
  expect(parseBotItemQuestionNotificationId('bot-item-ask:item:0')).toBeNull()
  expect(parseBotItemQuestionNotificationId('bot-item-ask:item:1e2')).toBeNull()
  expect(parseBotItemQuestionNotificationId('bot-item-ask::12')).toBeNull()
  expect(parseBotItemQuestionNotificationId('agent-attention:s1:prompt:12')).toBeNull()
})

it('retires the phone push once when an owner answers and leaves no-op when already cleared', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const { controller, sent, dismissed } = makeController(state.directory)
  const host = makeHost(controller, wrapStore(store))
  host.store(false)

  const item = addItemWithQuestion(store, { structured: true })
  sendAskNotice(host, controller, item.record, item.askedId)
  expect(sent).toHaveLength(1)
  const delivered = sent[0]!
  const notificationId = `bot-item-ask:${item.uid}:${item.askedId}`

  store.ownerComment(item.uid, 'Yes', OWNER_ACTOR)
  host.changed([item.record])
  await flushAsync()

  expect(dismissed).toEqual([
    {
      type: 'dismiss',
      notificationId,
      notificationEpoch: controller.getEpoch(),
      notificationSeq: delivered.notificationSeq! + 1,
      dismissedDelivery: {
        notificationId,
        notificationEpoch: delivered.notificationEpoch!,
        notificationSeq: delivered.notificationSeq!
      }
    }
  ])
  expect(
    controller.reconcileDismissedPushes([
      {
        notificationId,
        notificationEpoch: delivered.notificationEpoch!,
        notificationSeq: delivered.notificationSeq!
      }
    ])
  ).toEqual([
    {
      notificationId,
      notificationEpoch: delivered.notificationEpoch!,
      notificationSeq: delivered.notificationSeq!
    }
  ])

  // Repeat change with no live question delivery emits no second dismiss.
  host.changed([item.record])
  await flushAsync()
  expect(dismissed).toHaveLength(1)
})

it('keeps push live on plain comment over an open structured ask, but retires on prose needs-you move', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const { controller, dismissed } = makeController(state.directory)
  const host = makeHost(controller, wrapStore(store))
  host.store(false)

  const structured = addItemWithQuestion(store, { structured: true })
  const prose = addItemWithQuestion(store, { structured: false, title: 'Prose check' })
  sendAskNotice(host, controller, structured.record, structured.askedId)
  sendAskNotice(host, controller, prose.record, prose.askedId)

  store.ownerComment(
    structured.uid,
    'Checking later',
    OWNER_ACTOR,
    [],
    Date.now(),
    undefined,
    undefined,
    true
  )
  host.changed([structured.record])
  await flushAsync()
  expect(dismissed).toEqual([])

  store.ownerComment(prose.uid, 'Go ahead', OWNER_ACTOR, [], Date.now(), undefined, undefined, true)
  host.changed([prose.record])
  await flushAsync()
  expect(dismissed.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${prose.uid}:${prose.askedId}`
  ])
})

it('retires a superseded push when replaced by a newer ask, even if needsPermission was turned off', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const { controller, sent, dismissed } = makeController(state.directory)
  const host = makeHost(controller, wrapStore(store))
  host.store(false)

  const first = addItemWithQuestion(store, { structured: true })
  sendAskNotice(host, controller, first.record, first.askedId)
  const { eventId: secondId } = store.set(
    first.uid,
    {
      status: 'needs_you',
      ask: { questions: [{ prompt: 'Ship v2?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
    },
    BOT_ACTOR
  )
  const mutedBot = { ...BOT, notifications: { ...BOT.notifications, needsPermission: false } }
  sendAskNotice(host, controller, first.record, secondId!, mutedBot)

  expect(sent.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${first.uid}:${first.askedId}`
  ])
  expect(dismissed.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${first.uid}:${first.askedId}`
  ])
})

it('retires pushes when status moves away from needs_you, item is snoozed, or bot is forgotten', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const { controller, dismissed } = makeController(state.directory)
  const host = makeHost(controller, wrapStore(store))
  host.store(false)

  const working = addItemWithQuestion(store, { structured: true, title: 'Working' })
  const closed = addItemWithQuestion(store, { structured: true, title: 'Canceled' })
  const snoozed = addItemWithQuestion(store, { structured: true, title: 'Snoozed' })
  const forgotten = addItemWithQuestion(store, { structured: true, title: 'Bot forgotten' })
  for (const item of [working, closed, snoozed, forgotten]) {
    sendAskNotice(host, controller, item.record, item.askedId)
  }

  store.ownerStatus({ uids: [working.uid], to: 'working' }, OWNER_ACTOR)
  store.ownerStatus({ uids: [closed.uid], to: 'canceled', reason: 'no longer needed' }, OWNER_ACTOR)
  store.ownerSnooze(
    {
      items: [{ uid: snoozed.uid, othersLastEventId: snoozed.askedId }],
      until: Date.now() + 60_000
    },
    OWNER_ACTOR
  )
  host.changed([working.record, closed.record, snoozed.record])
  await flushAsync()

  // Unsnoozing after retirement is a clean no-op.
  store.ownerSnooze(
    { items: [{ uid: snoozed.uid, othersLastEventId: snoozed.askedId }], until: null },
    OWNER_ACTOR
  )
  host.changed([snoozed.record])
  await flushAsync()

  await host.forgetBot(BOT.id)
  await flushAsync()

  expect(dismissed.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${working.uid}:${working.askedId}`,
    `bot-item-ask:${closed.uid}:${closed.askedId}`,
    `bot-item-ask:${snoozed.uid}:${snoozed.askedId}`,
    `bot-item-ask:${forgotten.uid}:${forgotten.askedId}`
  ])
})

it('retires persisted prior-epoch pushes on startup recovery with the original delivery fence', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())

  const item = addItemWithQuestion(store, { structured: true })
  const first = makeController(state.directory)
  const firstHost = makeHost(first.controller, wrapStore(store))
  sendAskNotice(firstHost, first.controller, item.record, item.askedId)
  const delivered = first.sent[0]!
  const priorEpoch = first.controller.getEpoch()
  await first.controller.closeDismissals()
  firstHost.dispose()

  store.ownerStatus({ uids: [item.uid], to: 'done' }, OWNER_ACTOR)

  const second = makeController(state.directory, { configure: false })
  let finishRecoveryRead!: () => void
  const recoveryReadDone = new Promise<void>((resolve) => {
    finishRecoveryRead = resolve
  })
  const secondHost = makeHost(
    second.controller,
    wrapStore(store, {
      viewRows: async (...args) => {
        const result = await store.viewRows(...args)
        finishRecoveryRead()
        return result
      }
    })
  )
  // Real startup order: startRecovery runs before the RPC server configures the dismissal store.
  secondHost.startRecovery()
  await flushAsync()
  expect(second.dismissed).toEqual([])
  second.controller.configureDismissalStore(state.directory)
  await recoveryReadDone
  await flushAsync()

  const notificationId = `bot-item-ask:${item.uid}:${item.askedId}`
  expect(second.dismissed).toEqual([
    {
      type: 'dismiss',
      notificationId,
      notificationEpoch: second.controller.getEpoch(),
      notificationSeq: 1,
      dismissedDelivery: {
        notificationId,
        notificationEpoch: priorEpoch,
        notificationSeq: delivered.notificationSeq!
      }
    }
  ])
  expect(
    second.controller.reconcileDismissedPushes([
      {
        notificationId,
        notificationEpoch: priorEpoch,
        notificationSeq: delivered.notificationSeq!
      }
    ])
  ).toEqual([
    {
      notificationId,
      notificationEpoch: priorEpoch,
      notificationSeq: delivered.notificationSeq!
    }
  ])
})

it('does not retire a newer ask dispatched while an earlier reconciliation read is in flight', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  let releaseRead!: () => void
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve
  })
  const item = addItemWithQuestion(store, { structured: true })
  const staleRows = store.viewRows([item.uid], false, undefined, false)
  let blockNext = true
  const viewRows: BotItemsRemote['viewRows'] = async (...args) => {
    if (blockNext) {
      blockNext = false
      await readGate
      return {
        ...staleRows,
        items: staleRows.items.map((row) => ({ ...row, status: 'working' as const }))
      }
    }
    return store.viewRows(...args)
  }

  const { controller, dismissed } = makeController(state.directory)
  const host = makeHost(controller, wrapStore(store, { viewRows }))
  host.store(false)

  sendAskNotice(host, controller, item.record, item.askedId)
  host.changed([item.record])

  const { eventId: nextId } = store.set(
    item.uid,
    {
      status: 'needs_you',
      ask: { questions: [{ prompt: 'Follow-up?', options: [{ label: 'A' }, { label: 'B' }] }] }
    },
    BOT_ACTOR
  )
  sendAskNotice(host, controller, item.record, nextId!)

  // First ask was superseded immediately; release the stale working read and verify the new ask stays live.
  releaseRead()
  await flushAsync()

  expect(dismissed.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${item.uid}:${item.askedId}`
  ])
  expect(
    controller
      .liveDeliveriesWithPrefix(BOT_ITEM_QUESTION_NOTIFICATION_PREFIX)
      .map((entry) => entry.notificationId)
  ).toEqual([`bot-item-ask:${item.uid}:${nextId!}`])
})

it('retires a persisted replaced ask on recovery even when the replacement produced no push', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const firstItem = addItemWithQuestion(store, { structured: true })
  const first = makeController(state.directory)
  const firstHost = makeHost(first.controller, wrapStore(store))
  sendAskNotice(firstHost, first.controller, firstItem.record, firstItem.askedId)
  const delivered = first.sent[0]!
  const priorEpoch = first.controller.getEpoch()
  await first.controller.closeDismissals()
  firstHost.dispose()

  const second = makeController(state.directory, { configure: false })
  const secondHost = makeHost(second.controller, wrapStore(store))
  secondHost.startRecovery()
  await flushAsync()

  const { eventId: replacementId } = store.set(
    firstItem.uid,
    {
      status: 'needs_you',
      ask: { questions: [{ prompt: 'Ship v2?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
    },
    BOT_ACTOR
  )
  const mutedBot = { ...BOT, notifications: { ...BOT.notifications, needsPermission: false } }
  sendAskNotice(secondHost, second.controller, firstItem.record, replacementId!, mutedBot)
  expect(second.sent).toEqual([])

  second.controller.configureDismissalStore(state.directory)
  await flushAsync()

  const notificationId = `bot-item-ask:${firstItem.uid}:${firstItem.askedId}`
  expect(second.dismissed).toEqual([
    {
      type: 'dismiss',
      notificationId,
      notificationEpoch: second.controller.getEpoch(),
      notificationSeq: 1,
      dismissedDelivery: {
        notificationId,
        notificationEpoch: priorEpoch,
        notificationSeq: delivered.notificationSeq!
      }
    }
  ])
})

it('retires an answered single-question ask staying in needs_you without falsely retiring reopened asks', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const { controller, dismissed } = makeController(state.directory)
  const host = makeHost(controller, wrapStore(store))
  host.store(false)

  const answered = addItemWithQuestion(store, { structured: true, title: 'Stay in needs_you' })
  sendAskNotice(host, controller, answered.record, answered.askedId)
  store.ownerStatus({ uids: [answered.uid], to: 'needs_you', comment: 'Yes' }, OWNER_ACTOR)
  host.changed([answered.record])
  await flushAsync()
  expect(store.get(answered.uid)?.status).toBe('needs_you')
  expect(dismissed.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${answered.uid}:${answered.askedId}`
  ])

  const reopened = addItemWithQuestion(store, { structured: true, title: 'Reopened' })
  store.set(reopened.uid, { status: 'done' }, BOT_ACTOR)
  store.set(reopened.uid, { status: 'working' }, BOT_ACTOR)
  const { eventId: reopenStatusId } = store.set(
    reopened.uid,
    {
      status: 'needs_you',
      ask: { questions: [{ prompt: 'Retry?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
    },
    BOT_ACTOR
  )
  // Add a trailing bot comment so lastEventId > reopenStatusId without any new status event.
  store.comment(reopened.uid, 'Extra context', BOT_ACTOR)
  sendAskNotice(host, controller, store.get(reopened.uid)!, reopenStatusId!)
  await flushAsync()
  expect(dismissed.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${answered.uid}:${answered.askedId}`
  ])
})

it('reconciles immediately after dispatching a push so an ask answered before dispatch is retired', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const { controller, sent, dismissed } = makeController(state.directory)
  const host = makeHost(controller, wrapStore(store))
  host.store(false)

  const item = addItemWithQuestion(store, { structured: true })
  store.ownerComment(item.uid, 'Yes', OWNER_ACTOR)
  host.changed([item.record])
  await flushAsync()
  expect(sent).toEqual([])
  expect(dismissed).toEqual([])

  sendAskNotice(host, controller, item.record, item.askedId)
  await flushAsync()

  expect(sent.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${item.uid}:${item.askedId}`
  ])
  expect(dismissed.map((event) => event.notificationId)).toEqual([
    `bot-item-ask:${item.uid}:${item.askedId}`
  ])
})

it('retires a persisted ask snoozed and unsnoozed before recovery without retiring a later ask', async () => {
  const store = BotItemsStore.open(':memory:')
  cleanupFns.push(() => store.dispose())
  const item = addItemWithQuestion(store, { structured: true, title: 'Snoozed offline' })

  const first = makeController(state.directory)
  const firstHost = makeHost(first.controller, wrapStore(store))
  sendAskNotice(firstHost, first.controller, item.record, item.askedId)
  const delivered = first.sent[0]!
  const priorEpoch = first.controller.getEpoch()
  await first.controller.closeDismissals()
  firstHost.dispose()

  store.ownerSnooze(
    {
      items: [{ uid: item.uid, othersLastEventId: item.askedId }],
      until: Date.now() + 60_000
    },
    OWNER_ACTOR
  )
  store.ownerSnooze(
    { items: [{ uid: item.uid, othersLastEventId: item.askedId }], until: null },
    OWNER_ACTOR
  )

  const second = makeController(state.directory, { configure: false })
  const secondHost = makeHost(second.controller, wrapStore(store))
  secondHost.startRecovery()
  second.controller.configureDismissalStore(state.directory)
  await flushAsync()

  const firstNotificationId = `bot-item-ask:${item.uid}:${item.askedId}`
  expect(second.dismissed).toEqual([
    {
      type: 'dismiss',
      notificationId: firstNotificationId,
      notificationEpoch: second.controller.getEpoch(),
      notificationSeq: 1,
      dismissedDelivery: {
        notificationId: firstNotificationId,
        notificationEpoch: priorEpoch,
        notificationSeq: delivered.notificationSeq!
      }
    }
  ])

  const { eventId: secondAskId } = store.set(
    item.uid,
    {
      status: 'needs_you',
      ask: { questions: [{ prompt: 'Still ship?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
    },
    BOT_ACTOR
  )
  sendAskNotice(secondHost, second.controller, store.get(item.uid)!, secondAskId!)
  await flushAsync()

  expect(second.dismissed).toHaveLength(1)
  expect(
    second.controller
      .liveDeliveriesWithPrefix(BOT_ITEM_QUESTION_NOTIFICATION_PREFIX)
      .map((entry) => entry.notificationId)
  ).toEqual([`bot-item-ask:${item.uid}:${secondAskId!}`])
})
