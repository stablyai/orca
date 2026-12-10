import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../../shared/bots/bot-item-mail-sender'
import { botItemEventId } from '../../../../shared/bots/bot-items'
import { noteBotItemWrite } from '../../../bots/bot-item-chat-notes'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { botItemsStoreFile } from '../../../bots/bot-items-input'
import { BotItemsHost, type BotItemsHostDeps } from '../../../bots/bot-items-runtime'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import { BotsDbWorkerClient } from '../../../bots/db-worker/bots-db-worker-client'
import {
  closeBotsDbStores,
  handleBotsDbRequest
} from '../../../bots/db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { BotItemMail } from '../../../bots/bot-items-schema'
import { botItemMailId, sendBotItemMail } from './bots-items-mail'
import { withdrawItemAsk } from './bots-items-withdraw-ask'
import {
  BOT_ID,
  GONE_ACTOR,
  HOME,
  HOME_ACTOR,
  OTHER_BOT_ACTOR,
  OWNER_ACTOR,
  type Rig,
  SIBLING,
  SIBLING_ACTOR,
  THREAD,
  THREAD_ACTOR,
  THREAD_NEXT,
  THREAD_TIP,
  THREAD_UNLOADED,
  createRig,
  disposeRig
} from './bots-items-self-echo-mail.test-fixture'

// The production drain's store lives in the profile directory: the rig's own temp directory.
const profile = vi.hoisted(() => ({ directory: '' }))
vi.mock('../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profile.directory
}))

const workers: (() => void)[] = []

afterEach(async () => {
  for (const dispose of workers.splice(0)) {
    dispose()
  }
  await disposeRig()
})

describe('sendBotItemMail same-bot sibling-chat self-echoes', () => {
  it('skips passive notes for non-ask same-bot sibling-chat updates and appends notes for sibling-chat asks without waking', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Investigate flaky check',
        status: 'planned',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.set(
      uid,
      { status: 'working', comment: 'Picked this up in the side chat.' },
      SIBLING_ACTOR
    )

    const [nonAsk] = rig.items.owedMail(0).mails
    expect(nonAsk).toBeDefined()
    expect(await sendBotItemMail(rig.runtime, nonAsk!)).toBe(true)
    rig.items.markMailSent(nonAsk!.changes.map(({ event }) => event.id))

    expect(rig.mail.getMessageById(botItemMailId(nonAsk!.id))).toBeUndefined()
    expect(rig.wakes).toEqual([])
    expect(rig.items.owedMail(0).mails).toEqual([])
    expect(await rig.readNotes(HOME)).toEqual([])

    rig.items.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            {
              prompt: 'Should we retry the check?',
              options: [{ label: 'Yes' }, { label: 'No' }]
            }
          ]
        }
      },
      SIBLING_ACTOR
    )
    const [asked] = rig.items.owedMail(0).mails
    expect(asked).toBeDefined()
    expect(await sendBotItemMail(rig.runtime, asked!)).toBe(true)
    rig.items.markMailSent(asked!.changes.map(({ event }) => event.id))

    expect(rig.mail.getMessageById(botItemMailId(asked!.id))).toBeUndefined()
    expect(rig.wakes).toEqual([])

    const notes = await rig.readNotes(HOME)
    expect(notes).toEqual([
      {
        kind: 'bot-item-note',
        noteId: `m${asked!.id}`,
        by: { kind: 'chat', chatId: SIBLING, title: 'Sibling Chat' },
        entries: [
          expect.objectContaining({
            uid,
            event: 'commented',
            question: expect.objectContaining({ text: 'Should we retry the check?' })
          }),
          expect.objectContaining({
            uid,
            event: 'status',
            from: 'working',
            to: 'needs_you'
          })
        ]
      }
    ])
  })

  it('inserts orca:items mail and wakes immediately for owner answers including askedInConversation', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: THREAD,
        source: { kind: 'thread', title: 'Support Thread' },
        title: 'Reply to customer thread',
        status: 'working',
        links: []
      },
      THREAD_ACTOR,
      1_000
    )

    const question = rig.items.set(
      uid,
      {
        status: 'needs_you',
        askedInConversation: THREAD,
        ask: {
          questions: [{ prompt: 'Send the refund?', options: [{ label: 'Yes' }, { label: 'No' }] }]
        }
      },
      THREAD_ACTOR,
      2_000
    )
    const item = rig.items.get(uid)!
    await noteBotItemWrite(
      { events: async (...args) => rig.items.events(...args) },
      THREAD,
      item,
      question.eventId!,
      undefined
    )

    rig.items.ownerComment(uid, 'Yes', OWNER_ACTOR)
    const [owed] = rig.items.owedMail(0).mails
    expect(owed).toBeDefined()

    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)

    const sent = rig.mail.getMessageById(botItemMailId(owed!.id))
    expect(sent).toBeDefined()
    expect(sent?.from_handle).toBe(BOT_ITEM_MAIL_SENDER)
    expect(sent?.to_handle).toBe(`orca_session_id:${THREAD}`)
    expect(JSON.parse(sent!.payload!)).toMatchObject({ askedInConversation: THREAD })
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${THREAD}`, type: 'status' }])

    const notes = await rig.readNotes(THREAD)
    expect(notes).toHaveLength(1)
    const questionId = botItemEventId(item.questionEvent!)
    expect(notes[0]?.entries[0]).toMatchObject({
      event: 'commented',
      question: { id: questionId, text: 'Send the refund?' }
    })
  })

  it('inserts orca:items mail and wakes immediately for a mixed batch with same-bot and owner changes', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Prepare release notes',
        status: 'working',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.comment(uid, 'Drafted changelog section.', SIBLING_ACTOR)
    rig.items.ownerComment(uid, 'Include the migration callout too.', OWNER_ACTOR)

    const owedList = rig.items.owedMail(0).mails
    expect(owedList).toHaveLength(2)
    const mixed: BotItemMail = {
      id: owedList[0]!.id,
      ownerBotId: BOT_ID,
      chatId: HOME,
      changes: owedList.flatMap((entry) => entry.changes)
    }

    expect(await sendBotItemMail(rig.runtime, mixed)).toBe(true)

    const sent = rig.mail.getMessageById(botItemMailId(mixed.id))
    expect(sent).toBeDefined()
    expect(sent?.from_handle).toBe(BOT_ITEM_MAIL_SENDER)
    expect(sent?.subject).toContain('Your owner')
    expect(sent?.body).toContain('Drafted changelog section.')
    expect(sent?.body).toContain('Include the migration callout too.')
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])

    expect(await rig.readNotes(HOME)).toEqual([])
  })

  it("inserts orca:items mail and wakes immediately for another bot's change without writing a non-ask note", async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Audit API latency',
        status: 'working',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.link(uid, [{ kind: 'pr', ref: 'example-org/sample-repo#42' }], OTHER_BOT_ACTOR)
    const [owed] = rig.items.owedMail(0).mails
    expect(owed).toBeDefined()

    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)

    const sent = rig.mail.getMessageById(botItemMailId(owed!.id))
    expect(sent).toBeDefined()
    expect(sent?.from_handle).toBe(BOT_ITEM_MAIL_SENDER)
    expect(sent?.subject).toContain('Another agent linked to it')
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])

    expect(await rig.readNotes(HOME)).toEqual([])
  })

  it('stays idempotent across retries and host restarts without duplicating passive ask notes', async () => {
    const rig = await createRig()
    const { uid } = rig.items.add(
      {
        ownerBotId: BOT_ID,
        chatId: HOME,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Clean up stale branches',
        status: 'working',
        links: []
      },
      HOME_ACTOR
    )

    rig.items.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            { prompt: 'Prune stale branches?', options: [{ label: 'Yes' }, { label: 'No' }] }
          ]
        }
      },
      SIBLING_ACTOR
    )
    const [owed] = rig.items.owedMail(0).mails
    expect(owed).toBeDefined()

    // If the recipient chat clears/rotates context mid-capture, leave it owed so the retry writes the note.
    rig.rotateContextOnce()
    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(false)
    expect(await rig.readNotes(HOME)).toHaveLength(0)

    // Retry succeeds + immediate in-process retry before markMailSent commits does not duplicate.
    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)
    expect(await sendBotItemMail(rig.runtime, owed!)).toBe(true)
    expect(await rig.readNotes(HOME)).toHaveLength(1)
    expect(rig.wakes).toEqual([])
    expect(rig.mail.getMessageById(botItemMailId(owed!.id))).toBeUndefined()

    // Simulate crash before markMailSent: restart reopens SQLite stores with mail still 'owed'.
    await rig.restart()
    const [replayed] = rig.items.owedMail(0).mails
    expect(replayed?.id).toBe(owed!.id)
    expect(await sendBotItemMail(rig.runtime, replayed!)).toBe(true)
    rig.items.markMailSent(replayed!.changes.map(({ event }) => event.id))

    expect(await rig.readNotes(HOME)).toHaveLength(1)
    expect(rig.wakes).toEqual([])
    expect(rig.mail.getMessageById(botItemMailId(owed!.id))).toBeUndefined()

    // Restart after markMailSent: nothing remains owed.
    await rig.restart()
    expect(rig.items.owedMail(0).mails).toEqual([])
    expect(await rig.readNotes(HOME)).toHaveLength(1)
  })
})

/** The production drain: the items host's owed-mail pass, on the rig's profile through the bots DB
 *  worker's real client and handler. `beforeRoute` runs once each owed record has committed, as
 *  its mail starts routing. */
function drainOn(rig: Rig, beforeRoute: () => void = () => {}) {
  profile.directory = rig.dir
  const client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  workers.push(() => {
    client.dispose()
    closeBotsDbStores()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owed-mail pass reads only the store, the bots and sendMail.
  const host = new BotItemsHost({
    workRuntime: { getOrchestrationDb: () => rig.mail },
    db: client,
    bots: () => rig.runtime.bots.list(),
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id: string) => id,
    threadChats: () => [],
    automationRunChats: () => [],
    notify: () => {},
    sendMail: async (mail: BotItemMail) => {
      beforeRoute()
      return sendBotItemMail(rig.runtime, mail)
    }
  } as unknown as BotItemsHostDeps)
  return { host, store: host.store(false) }
}

const REASON = 'Antigravity is signed in again.'
const HANDED_OVER =
  "[Orca: This item's chat takes no mail now, so the work it held comes to this chat: pick it back up here.]"

/** An item made in `chatId`, whose chat asks its owner to sign in. */
async function askIn(
  store: BotItemsRemote,
  by: typeof THREAD_ACTOR | typeof GONE_ACTOR | typeof HOME_ACTOR | typeof SIBLING_ACTOR
): Promise<string> {
  const { uid } = await store.add(
    {
      ownerBotId: BOT_ID,
      chatId: by.chatId,
      source: { kind: 'thread', title: 'Support Thread' },
      title: 'Review PR #51618',
      status: 'working',
      links: []
    },
    by
  )
  await store.set(
    uid,
    {
      status: 'needs_you',
      comment: 'agy printed "Please sign in", so the review is held.',
      ask: { questions: [{ prompt: 'Can you sign in to Antigravity?', options: [] }] }
    },
    by
  )
  return uid
}

/** Withdraws the item's open question as the RPC does, from `by`'s chat. */
async function withdraw(
  rig: Rig,
  store: BotItemsRemote,
  uid: string,
  by: typeof HOME_ACTOR | typeof THREAD_ACTOR | typeof SIBLING_ACTOR
): Promise<void> {
  const item = (await store.get(uid))!
  const bot = rig.runtime.bots.list().find((entry) => entry.id === BOT_ID)!
  await withdrawItemAsk(rig.runtime, store, item, item.questionEvent!, REASON, {
    bot,
    actor: by
  })
}

/** The mail database's item mail and the items store's owed mail, read back from disk. */
async function persisted(rig: Rig, id: number) {
  for (const dispose of workers.splice(0)) {
    dispose()
  }
  const items = BotItemsStore.open(botItemsStoreFile(rig.dir))
  try {
    return {
      owed: items.owedMail(0).mails.length,
      mail: rig.mail.getMessageById(botItemMailId(id)) ?? null
    }
  } finally {
    items.dispose()
  }
}

/** The notice woke Home Chat alone, went there with the work handed to it, and nothing stays owed,
 *  read back from disk. */
async function expectHandedToHome(rig: Rig, id: number): Promise<void> {
  expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])
  const { owed, mail } = await persisted(rig, id)
  expect({ owed, to: mail?.to_handle }).toEqual({ owed: 0, to: `orca_session_id:${HOME}` })
  expect(mail?.body).toContain(HANDED_OVER)
}

describe('sendBotItemMail for a withdrawn question', () => {
  it("wakes the item's own chat, and nothing when its chat was known closed when it was withdrawn", async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)

    // Its chat is alive: the thread chat wakes to pick the held work back up.
    const live = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, live, HOME_ACTOR)
    const [toThread] = (await store.owedMail(0)).mails
    await host.sendOwedMail()
    expect(rig.mail.getMessageById(botItemMailId(toThread!.id))?.to_handle).toBe(
      `orca_session_id:${THREAD}`
    )
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${THREAD}`, type: 'status' }])

    // Its chat's tab was already closed when Home Chat withdrew it, so its mail falls back to Home
    // Chat, the chat that withdrew it: no wake, on the first send and on a replay.
    const orphan = await askIn(store, SIBLING_ACTOR)
    rig.closeTab(SIBLING)
    await withdraw(rig, store, orphan, HOME_ACTOR)
    const withdrawal = (await store.events(orphan, 0, 50)).at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn', itemChatClosed: true })
    const [toHome] = (await store.owedMail(0)).mails
    expect(await sendBotItemMail(rig.runtime, toHome!)).toBe(true)
    expect(await sendBotItemMail(rig.runtime, toHome!)).toBe(true)
    await host.sendOwedMail()
    expect(await persisted(rig, toHome!.id)).toEqual({ owed: 0, mail: null })
    expect(rig.wakes).toHaveLength(1)
  })

  it("wakes Home Chat when the item's chat closes after the withdrawal, before its mail routes", async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig, () => rig.closeTab(THREAD))
    const uid = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, uid, HOME_ACTOR)
    const [owed] = (await store.owedMail(0)).mails
    expect(owed?.chatId).toBe(THREAD)

    await host.sendOwedMail()

    // The work the closed chat held falls to Home Chat, which the mail wakes.
    expect(rig.wakes).toEqual([{ to: `orca_session_id:${HOME}`, type: 'status' }])
    const { owed: left, mail } = await persisted(rig, owed!.id)
    expect(left).toBe(0)
    expect(mail?.to_handle).toBe(`orca_session_id:${HOME}`)
    expect(mail?.body).toContain('withdrew the question, so it is In progress again')
    expect(mail?.body).toContain(HANDED_OVER)
  })

  it("wakes Home Chat when the item's chat closes before a retry", async () => {
    const rig = await createRig()
    let failed = false
    const { host, store } = drainOn(rig, () => {
      if (!failed) {
        failed = true
        throw new Error('items host not ready')
      }
    })
    const uid = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, uid, HOME_ACTOR)
    const [owed] = (await store.owedMail(0)).mails

    // The first pass fails before routing and leaves it owed; the chat closes before the retry.
    await host.sendOwedMail()
    expect((await store.owedMail(0)).mails.map((mail) => mail.id)).toEqual([owed!.id])
    expect(rig.wakes).toEqual([])
    rig.closeTab(THREAD)
    await host.sendOwedMail()

    await expectHandedToHome(rig, owed!.id)
  })

  // Unknown is not closed: each of these at the withdrawal leaves its mail news for Home Chat.
  const UNKNOWN_ITEM_CHATS: {
    state: string
    asker: typeof THREAD_ACTOR | typeof GONE_ACTOR
    /** Makes the item's chat unknown while it is withdrawn; returns what undoes it, if it passes. */
    during: (rig: Rig) => (() => void) | void
  }[] = [
    {
      state: 'flagged unreadable',
      asker: THREAD_ACTOR,
      during: (rig) => void rig.unreadable.add(THREAD)
    },
    { state: 'whose record never loaded', asker: GONE_ACTOR, during: () => {} },
    {
      state: 'whose /clear successor has not loaded',
      asker: THREAD_ACTOR,
      during: (rig) => void rig.cleared.set(THREAD, THREAD_UNLOADED)
    },
    {
      state: 'read while the records are locked',
      asker: THREAD_ACTOR,
      during: (rig) => {
        rig.throwing.add(THREAD)
        return () => rig.throwing.delete(THREAD)
      }
    },
    {
      state: 'withdrawn before the chat host is installed',
      asker: THREAD_ACTOR,
      during: (rig) => rig.hideHost()
    }
  ]

  it.each(UNKNOWN_ITEM_CHATS)(
    'wakes Home Chat with the work for an item chat $state, never treating it as closed',
    async ({ asker, during }) => {
      const rig = await createRig()
      let undo: (() => void) | void
      const { host, store } = drainOn(rig, () => {
        undo?.()
        undo = undefined
        rig.closeTab(THREAD)
      })
      const uid = await askIn(store, asker)
      undo = during(rig)
      await withdraw(rig, store, uid, HOME_ACTOR)

      // The saved withdrawal claims no closed chat.
      const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
      expect(withdrawal.data).toMatchObject({ cause: 'withdrawn' })
      expect(withdrawal.data).not.toHaveProperty('itemChatClosed')
      const [owed] = (await store.owedMail(0)).mails
      expect(owed?.chatId).toBe(asker.chatId)

      await host.sendOwedMail()

      await expectHandedToHome(rig, owed!.id)
    }
  )

  /** THREAD's lineage runs on to THREAD_TIP, whose tab is closed. */
  const closeLineage = (rig: Rig) => {
    rig.cleared.set(THREAD, THREAD_NEXT)
    rig.cleared.set(THREAD_NEXT, THREAD_TIP)
    rig.closeTab(THREAD_TIP)
  }

  it.each([
    { hop: 'root', unreadable: THREAD },
    { hop: 'intermediate', unreadable: THREAD_NEXT },
    { hop: 'tip', unreadable: THREAD_TIP }
  ])(
    'wakes Home Chat with the work when the closed lineage has a salvaged unreadable $hop',
    async ({ unreadable }) => {
      const rig = await createRig()
      const { host, store } = drainOn(rig)
      const uid = await askIn(store, THREAD_ACTOR)
      closeLineage(rig)
      rig.unreadable.add(unreadable)
      await withdraw(rig, store, uid, HOME_ACTOR)

      const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
      expect(withdrawal.data).toMatchObject({ cause: 'withdrawn' })
      expect(withdrawal.data).not.toHaveProperty('itemChatClosed')
      const [owed] = (await store.owedMail(0)).mails

      await host.sendOwedMail()

      await expectHandedToHome(rig, owed!.id)
    }
  )

  // The saved closed flag silences only the chat that withdrew it: here another chat did.
  it('wakes Home Chat when another chat withdrew a question whose chat was confirmed closed', async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    rig.closeTab(THREAD)
    await withdraw(rig, store, uid, SIBLING_ACTOR)

    const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn', itemChatClosed: true })
    const [owed] = (await store.owedMail(0)).mails

    await host.sendOwedMail()

    await expectHandedToHome(rig, owed!.id)
  })

  it('stays silent when every hop of the closed lineage reads back', async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    closeLineage(rig)
    await withdraw(rig, store, uid, HOME_ACTOR)

    const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn', itemChatClosed: true })
    const [owed] = (await store.owedMail(0)).mails

    await host.sendOwedMail()

    expect(rig.wakes).toEqual([])
    expect(await persisted(rig, owed!.id)).toEqual({ owed: 0, mail: null })
  })

  it("wakes the item chat's live /clear successor, with no hand-over", async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    rig.cleared.set(THREAD, THREAD_NEXT)
    await withdraw(rig, store, uid, HOME_ACTOR)

    const withdrawal = (await store.events(uid, 0, 50)).at(-1)!
    expect(withdrawal.data).not.toHaveProperty('itemChatClosed')
    const [owed] = (await store.owedMail(0)).mails

    await host.sendOwedMail()

    expect(rig.wakes).toEqual([{ to: `orca_session_id:${THREAD_NEXT}`, type: 'status' }])
    const { owed: left, mail } = await persisted(rig, owed!.id)
    expect(left).toBe(0)
    expect(mail?.to_handle).toBe(`orca_session_id:${THREAD_NEXT}`)
    expect(mail?.body).toContain('withdrew the question, so it is In progress again')
    expect(mail?.body).not.toContain(HANDED_OVER)
  })

  it('stays silent when a live chat withdraws its own question', async () => {
    const rig = await createRig()
    const { host, store } = drainOn(rig)
    const uid = await askIn(store, THREAD_ACTOR)
    await withdraw(rig, store, uid, THREAD_ACTOR)

    await host.sendOwedMail()

    const item = await store.get(uid)
    expect(item?.status).toBe('working')
    expect(rig.wakes).toEqual([])
    const events = await store.events(uid, 0, 50)
    const withdrawal = events.at(-1)!
    expect(withdrawal.data).toMatchObject({ cause: 'withdrawn' })
    expect(await persisted(rig, withdrawal.id)).toEqual({ owed: 0, mail: null })
  })
})
