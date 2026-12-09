import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItemsHostDeps } from './bot-items-runtime'
import { BotItemsHost } from './bot-items-runtime'
import { botItemsStoreFile } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import { botItemsNoticeParts } from '../../shared/bots/bot-items-notice-parts'
import { notifyItemsOfAutomationChange } from './runtime-bot-items'

const state = vi.hoisted(() => ({ directory: '/profile' }))
const directories: string[] = []

vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => state.directory
}))

function hostWith(deps: Partial<BotItemsHostDeps>): BotItemsHost {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests exercise only paths whose dependencies are supplied below.
  const defaults = {
    workRuntime: {},
    db: { items: vi.fn(), dispose: vi.fn() },
    bots: () => [],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id: string) => id,
    threadChats: () => [],
    automationRunChats: () => [],
    notify: () => {},
    sendMail: async () => true
  } as unknown as BotItemsHostDeps
  return new BotItemsHost({ ...defaults, ...deps })
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

it('invalidates just the Waiting rows linked to a changed automation', async () => {
  const store = BotItemsStore.open(':memory:')
  const notices: BotChangeScope[] = []
  const actor = { kind: 'bot', botId: 'bot', chatId: 'home' } as const
  const add = (title: string, ref: string, waiting: boolean) => {
    const { uid } = store.add(
      {
        ownerBotId: actor.botId,
        chatId: actor.chatId,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: [{ kind: 'automation', ref }]
      },
      actor
    )
    if (waiting) {
      store.set(uid, { status: 'waiting', note: 'Waiting for a check' }, actor)
    }
    return uid
  }
  try {
    const changed = add('Linked Waiting', 'changed', true)
    add('Linked working', 'changed', false)
    add('Unrelated Waiting', 'other', true)
    const remote: Pick<BotItemsRemote, 'itemsLinking' | 'viewRows'> = {
      itemsLinking: async (...args) => store.itemsLinking(...args),
      viewRows: async (...args) => store.viewRows(...args)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invalidation only reads these two worker operations.
    const host = { openedStore: () => remote as BotItemsRemote }
    const notify = (notice: BotChangeScope) => notices.push(notice)

    await notifyItemsOfAutomationChange(host, ['unlinked'], notify)
    await notifyItemsOfAutomationChange(host, ['changed'], notify)

    expect(notices).toEqual([
      { kinds: ['automations'], botIds: ['bot'], itemUids: { bot: [changed] } }
    ])
    expect(botItemsNoticeParts(notices[0], 'bot')).toEqual([changed])
    expect(botItemsNoticeParts({ kinds: ['automations'] }, 'bot')).toEqual([])
  } finally {
    store.dispose()
  }
})

it('counts old unanswered items on the host and refreshes at the next snooze expiry', async () => {
  const store = BotItemsStore.open(':memory:')
  const day = 86_400_000
  const now = 20 * day
  const wakeAt = now + day
  const actor = { kind: 'bot', botId: 'bot', chatId: 'home' } as const
  const addQuestion = (title: string) => {
    const { uid } = store.add(
      {
        ownerBotId: actor.botId,
        chatId: actor.chatId,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      actor,
      now - 7 * day
    )
    const { eventId } = store.set(
      uid,
      // A real open question: the owner's plain comment leaves it waiting, so it still counts.
      { status: 'needs_you', ask: { questions: [{ prompt: title, options: [] }] } },
      actor,
      now - 6 * day
    )
    return { uid, othersLastEventId: eventId! }
  }
  try {
    const old = addQuestion('Which release?')
    const snoozed = addQuestion('Which headline?')
    store.ownerSnooze({ items: [snoozed], until: wakeAt }, { kind: 'owner' }, now - day)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the count only reads the bot's identity and the original code's stale setting.
    const host = hostWith({ bots: () => [{ id: actor.botId, itemsStale: 5 }] as never })
    const needsYou: BotItemsRemote['needsYou'] = async (...args) => store.needsYou(...args)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host only asks this worker adapter for Needs you counts.
    vi.spyOn(host, 'existingStore').mockResolvedValue({ needsYou } as BotItemsRemote)

    expect(await host.needsYouCounts(now)).toEqual({
      counts: { bot: 1 },
      othersLast: { bot: old.othersLastEventId },
      staleInMs: day,
      at: now
    })
    expect(await host.needsYouCounts(now, { legacy: true })).toEqual({
      counts: {},
      othersLast: {},
      staleInMs: day,
      at: now
    })
    expect(await host.needsYouCounts(wakeAt)).toEqual({
      counts: { bot: 2 },
      othersLast: { bot: snoozed.othersLastEventId },
      at: wakeAt
    })
    expect(await host.needsYouCounts(wakeAt, { legacy: true })).toEqual({
      counts: { bot: 1 },
      othersLast: { bot: snoozed.othersLastEventId },
      staleInMs: 5 * day,
      at: wakeAt
    })
    expect(await host.needsYouCounts(wakeAt + 5 * day, { legacy: true })).toEqual({
      counts: {},
      othersLast: {},
      at: wakeAt + 5 * day
    })
    const commentAt = wakeAt + 6 * day
    store.ownerComment(
      old.uid,
      'I will respond this week.',
      { kind: 'owner' },
      [],
      commentAt,
      undefined,
      undefined,
      true
    )
    expect(await host.needsYouCounts(commentAt, { legacy: true })).toEqual({
      counts: { bot: 1 },
      othersLast: { bot: old.othersLastEventId },
      staleInMs: 5 * day,
      at: commentAt
    })
  } finally {
    store.dispose()
  }
})

it('keeps item-mail attachment retention unknown only while an existing store cannot read', async () => {
  const read = vi.fn<() => Promise<string[]>>()
  state.directory = await mkdtemp(join(tmpdir(), 'orca-item-retention-'))
  directories.push(state.directory)
  const remote = { owedCommentAttachmentUploads: read }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retention path reads only this method of the store.
  const host = hostWith({ db: { items: vi.fn(() => remote), dispose: vi.fn() } as never })

  expect(await host.owedCommentAttachmentUploads(state.directory, '/attachments')).toEqual(
    new Set()
  )

  await writeFile(botItemsStoreFile(state.directory), '')

  read.mockRejectedValueOnce(new Error('items database is temporarily unavailable'))
  expect(await host.owedCommentAttachmentUploads(state.directory, '/attachments')).toBeNull()

  read.mockResolvedValueOnce(['recovered-upload'])
  expect(await host.owedCommentAttachmentUploads(state.directory, '/attachments')).toEqual(
    new Set(['recovered-upload'])
  )
})

it('shows an item from a replaced Home Chat as a plain chat, under its own title', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: owningChat reads only a bot's id and chatSessionId.
  const bots = () => [{ id: 'bo', chatSessionId: 'home-2' }] as never
  const titles: Record<string, string> = { 'home-1': 'Share dialog planning', 'home-2': 'Home' }
  const source = { kind: 'home', title: 'Home Chat' } as const
  const host = hostWith({ bots, chatTitle: (id) => titles[id] ?? null })
  const untitled = hostWith({ bots })

  expect(host.owningChat({ chatId: 'home-1', ownerBotId: 'bo', source })).toEqual({
    id: 'home-1',
    kind: 'chat',
    title: 'Share dialog planning'
  })
  expect(untitled.owningChat({ chatId: 'home-1', ownerBotId: 'bo', source })).toEqual({
    id: 'home-1',
    kind: 'chat',
    title: null
  })
  expect(host.owningChat({ chatId: 'home-2', ownerBotId: 'bo', source }).kind).toBe('home')
})

it('opens an unopened on-disk items store for waitEnded and startup recovery, and skips when absent', async () => {
  state.directory = await mkdtemp(join(tmpdir(), 'orca-item-wait-ended-host-'))
  directories.push(state.directory)

  const ended = {
    id: 'wait-1',
    name: 'PR stablyai/orca#48061',
    ending: { kind: 'cancelled' as const, at: 1_700_000_000_000 }
  }
  const waitEnded = vi.fn(async () => [{ uid: 'item-1', ownerBotId: 'owner-1' }])
  const notify = vi.fn()
  const itemsFactory = vi.fn(() => ({ waitEnded }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: waitEnded exercises only the store's waitEnded op.
  const host = hostWith({ db: { items: itemsFactory, dispose: vi.fn() } as never, notify })

  // No items file on disk yet: must not create or open a store.
  await host.waitEnded(ended)
  expect(itemsFactory).not.toHaveBeenCalled()
  expect(waitEnded).not.toHaveBeenCalled()
  expect(notify).not.toHaveBeenCalled()

  // Once an items file exists on disk, waitEnded opens it even before any UI read.
  await writeFile(botItemsStoreFile(state.directory), '')
  await host.waitEnded(ended)
  expect(itemsFactory).toHaveBeenCalledOnce()
  expect(waitEnded).toHaveBeenCalledWith(ended)
  expect(notify).toHaveBeenCalledOnce()

  // Startup recovery on a fresh host also opens the unopened on-disk store to send owed mail.
  const owedMail = vi.fn(async (after: number) =>
    after === 0
      ? {
          mails: [{ item: { uid: 'item-1' }, changes: [{ event: { id: 1 } }] }],
          through: 1
        }
      : { mails: [], through: null }
  )
  const markMailSent = vi.fn(async () => undefined)
  let resolveMail!: () => void
  const mailed = new Promise<void>((resolve) => {
    resolveMail = resolve
  })
  const sendMail = vi.fn(async () => {
    resolveMail()
    return true
  })
  const recoveryHost = hostWith({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup recovery exercises only owedMail and markMailSent.
    db: { items: vi.fn(() => ({ owedMail, markMailSent })), dispose: vi.fn() } as never,
    sendMail
  })
  recoveryHost.startRecovery()
  await mailed
  expect(owedMail).toHaveBeenCalledWith(0)
  expect(sendMail).toHaveBeenCalledOnce()
  host.dispose()
  recoveryHost.dispose()
})
