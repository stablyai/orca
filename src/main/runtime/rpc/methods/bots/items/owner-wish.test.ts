import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotItemWishEdit, BotItemWishFile } from '#shared/bots/items/bot-item-wish'
import { BOT_ITEM_STATUSES } from '#shared/bots/items/bot-items'
import type { TeamRole } from '#shared/bots/sharing/bot-share-role'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import type { BotItemBotActor } from '../../../../../bots/items/bot-items-input'
import type { BOT_ITEMS_READ_OPS } from '../../../../../bots/items/bot-items-ops'
import { BotItemsHost } from '../../../../../bots/items/bot-items-runtime'
import type { BotItemMail } from '../../../../../bots/items/bot-items-schema'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { createBotMemoryRecord } from '../../../../../bots/soul-memory/bot-memory-record'
import { BotShareRoles, TEAM_UNREAD_PAUSE_MS } from '../../../../../bots/team-share/bot-share-roles'
import { botHomeFolder, localBotHomeFilesystem } from '../../../../../bots/workspaces/bot-home'
import type { RpcContext } from '../../../core'
import { BOT_ITEMS_OWNER_METHODS } from './owner-methods'
import { resolveItem } from './write-support'

const SCOUT: BotItemBotActor = { kind: 'bot', botId: 'scout', chatId: 'lea-chat' }
const [BEN, LEA, ROSA] = ['ben', 'lea', 'rosa']
const share = (accountId: string, byTeam: boolean) => ({
  kind: 'account' as const,
  shareId: byTeam ? `team-crew-${accountId}` : `share-${accountId}`,
  accountId,
  name: accountId === BEN ? 'Ben Cole' : accountId,
  email: `${accountId}@example.com`,
  addedAt: 1,
  acceptedAt: 1
})
// Rosa has the bot by hand: full access, and no role on the team.
const BOT = makeTestBot({
  id: 'scout',
  folder: 'wish-test-bot',
  shares: [share(BEN, true), share(LEA, true), share(ROSA, false)]
})

let root: string
let store: BotItemsStore
let host: BotItemsHost
let mails: BotItemMail[]
let readAt: number
let roles: Record<string, TeamRole>
let shareRoles: BotShareRoles

const soul = () => join(botHomeFolder(BOT), 'SOUL.md')
const memory = () => join(botHomeFolder(BOT), 'MEMORY.md')

beforeEach(async () => {
  // Never the bots of this computer: the test setup gives each file a data folder of its own.
  if (!botHomeFolder(BOT).includes('orca-vitest-userdata-')) {
    throw new Error(botHomeFolder(BOT))
  }
  mkdirSync(botHomeFolder(BOT), { recursive: true })
  root = mkdtempSync(join(tmpdir(), 'orca-wish-'))
  writeFileSync(
    soul(),
    'Be kind.\nNever deploy on Fridays without tests.\nNever deploy on Fridays.\n'
  )
  writeFileSync(
    memory(),
    '# Memory\n\n- 2026-01-02 Ben pays.\n- 2026-01-01 Ben pays.\n- Old note.\n'
  )
  mails = []
  readAt = Date.now()
  roles = { [BEN]: 'admin', [LEA]: 'member', [ROSA]: 'member' }
  store = BotItemsStore.open(':memory:')
  host = new BotItemsHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nothing here links work.
    workRuntime: { parts: { orchestration: { getOrchestrationDb: () => null } } } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store itself, without its worker.
    db: { items: () => store as never, dispose: () => {} },
    bots: () => [BOT],
    githubCache: () => ({ pr: {}, issue: {} }),
    automations: () => [],
    chatTitle: () => null,
    chatExists: () => true,
    chatRoot: (id) => id,
    threadChats: () => [],
    automationRunChat: () => false,
    notify: () => {},
    sendMail: async (mail) => Boolean(mails.push(mail))
  })
  shareRoles = new BotShareRoles({
    file: () => join(root, 'teams.json'),
    bots: () => [BOT],
    changed: () => {}
  })
  await saveTeam()
})

afterEach(() => {
  host.dispose()
  store.dispose()
  rmSync(root, { recursive: true, force: true })
  rmSync(botHomeFolder(BOT), { recursive: true, force: true })
})

const saveTeam = () =>
  shareRoles.saveTeams(
    new Map([
      [
        BOT.id,
        {
          key: 'crew',
          orgId: 'org',
          teamName: 'Crew',
          ownerId: 'maya',
          readAt,
          people: Object.entries(roles).map(([accountId, role]) => ({ accountId, role }))
        }
      ]
    ])
  )

/** One call as the owner (null), or as somebody the bot is shared with. */
async function call(who: string | null, name: string, params: Record<string, unknown>) {
  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === `bots.items.owner.${name}`)!
  const context = {
    ...(who ? { callerScope: { kind: 'bot-share', botId: BOT.id, accountId: who } } : {}),
    runtime: {
      parts: {
        bots: {
          botItems: host,
          records: {
            assertEnabled: () => {},
            list: () => [BOT],
            shareRoles,
            memory: records
          }
        },
        orchestration: {
          openedDb: null,
          orchestrationDbPath: () => null,
          getOrchestrationDb: () => null
        }
      }
    }
  }
  return method.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case passes its method's own params.
    method.params!.parse({ botId: BOT.id, ...params }) as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these fields.
    context as unknown as RpcContext
  )
}
const records = createBotMemoryRecord(localBotHomeFilesystem)

function wish(file: BotItemWishFile, ...edits: BotItemWishEdit[]) {
  const { uid } = store.makeWish(
    {
      chatId: SCOUT.chatId,
      source: { kind: 'chat', title: null },
      title: 'Friday deploys',
      wish: { file, edits, why: 'Lea wants this.', askedBy: LEA },
      workIsFor: []
    },
    SCOUT
  )
  return { item: uid, version: store.getWithWishes(uid)!.version }
}
const LINE = { old: 'Never deploy on Fridays.', next: 'Never deploy on Fridays or Sundays.' }
const press = (who: string | null, on: { item: string; version: number }, yes = true) =>
  call(who, 'decide', { ...on, yes })

describe('a wish for the soul or memory', () => {
  it.each([
    ['a Member', LEA],
    ['somebody with the bot by hand', ROSA],
    ['an admin whose team was not read for too long', BEN]
  ])('is nothing %s sees, answers or closes', async (_who, person) => {
    if (person === BEN) {
      readAt = Date.now() - TEAM_UNREAD_PAUSE_MS - 1000
      await saveTeam()
    }
    const before = readFileSync(soul(), 'utf8')
    const on = wish('soul', LINE)
    await expect(press(person, on)).rejects.toThrow()
    await expect(call(person, 'show', { item: '1' })).rejects.toThrow('No item 1 on')
    await expect(
      call(person, 'comment', { item: on.item, text: 'yes', wish: true })
    ).rejects.toThrow()
    await expect(call(person, 'status', { items: [on.item], status: 'done' })).rejects.toThrow()
    for (const scope of [{}, { everyone: true }, { person: null }, { uids: [on.item] }]) {
      await expect(call(person, 'list', scope)).resolves.toMatchObject({ items: [], counts: {} })
    }
    expect(readFileSync(soul(), 'utf8')).toBe(before)
    expect(store.getWithWishes(on.item)!.status).toBe('needs_you')
  })

  it('is on the list of the owner and of a team admin, and a yes of theirs saves only that line', async () => {
    const on = wish('soul', LINE)
    for (const person of [null, BEN]) {
      await expect(call(person, 'list', {})).resolves.toMatchObject({
        items: [{ uid: on.item, wish: { file: 'soul' } }]
      })
    }
    await press(BEN, on)
    expect(readFileSync(soul(), 'utf8')).toBe(
      'Be kind.\nNever deploy on Fridays without tests.\nNever deploy on Fridays or Sundays.\n'
    )
    expect(store.getWithWishes(on.item)).toMatchObject({
      status: 'done',
      wish: { decided: { yes: true, by: { person: { accountId: BEN, name: 'Ben Cole' } } } }
    })
  })

  it('takes the first of two presses, and tells the other who decided', async () => {
    const on = wish('soul', LINE)
    const [first, second] = await Promise.allSettled([press(BEN, on, false), press(null, on)])
    expect(first.status).toBe('fulfilled')
    expect(second).toMatchObject({ reason: { message: 'Ben Cole already said no.' } })
    expect(readFileSync(soul(), 'utf8')).toContain('Never deploy on Fridays.\n')
    expect(mails).toHaveLength(1)
  })

  it('refuses a yes to a version the person did not see', async () => {
    const on = wish('soul', LINE)
    store.reviseWish(on.item, { edits: [{ ...LINE, next: '' }], why: '', title: 'New' }, SCOUT)
    await expect(press(null, on)).rejects.toThrow('This changed since you looked.')
    expect(readFileSync(soul(), 'utf8')).toContain('Never deploy on Fridays.\n')
  })

  it('takes no other write, from the bot, from people or from an older app', async () => {
    const { item, version } = wish('soul', LINE)
    const owner = { kind: 'owner' } as const
    const writes = [
      () => store.close(item, 'done', undefined, SCOUT),
      () => store.set(item, { status: 'working' }, SCOUT),
      () => store.set(item, { title: 'Other' }, SCOUT),
      () => store.comment(item, 'Hi', SCOUT),
      () => store.link(item, [{ kind: 'file', ref: 'a' }], SCOUT),
      () => store.reassign(item, { kind: 'owner' }, owner),
      () => store.ownerStatus({ uids: [item], to: 'done' }, owner),
      () =>
        store.ownerSnooze(
          { items: [{ uid: item, othersLastEventId: 99 }], until: Date.now() + 9999 },
          owner
        ),
      () => store.ownerComment(item, 'yes', owner)
    ]
    writes.forEach((write) => expect(write).toThrow('waits for a yes or no'))
    expect(store.getWithWishes(item)).toMatchObject({
      version,
      status: 'needs_you',
      title: 'Friday deploys'
    })
    await expect(resolveItem(host.store(), '1')).rejects.toThrow('No item 1')
  })

  it('hands other words to the bot and keeps waiting for a yes', async () => {
    const on = wish('soul', LINE)
    await call(BEN, 'comment', { item: on.item, text: 'yes, but shorter', wish: true })
    expect(store.getWithWishes(on.item)!.status).toBe('working')
    expect(readFileSync(soul(), 'utf8')).toContain('Never deploy on Fridays.\n')
    store.reviseWish(
      on.item,
      { edits: [{ ...LINE, next: 'No Friday deploys.' }], why: '', title: 'New' },
      SCOUT
    )
    await press(BEN, { item: on.item, version: store.getWithWishes(on.item)!.version })
    expect(readFileSync(soul(), 'utf8')).toContain('\nNo Friday deploys.\n')
  })

  it('saves nothing once the line changed, or when it stands there twice', async () => {
    const on = wish('soul', LINE)
    writeFileSync(soul(), 'Never deploy on Fridays in May.\n')
    await expect(press(null, on)).rejects.toThrow('This line has changed since then')
    writeFileSync(soul(), `${LINE.old}\nA\n${LINE.old}\n`)
    await expect(press(null, on)).rejects.toThrow('This line has changed since then')
    expect(readFileSync(soul(), 'utf8')).toBe(`${LINE.old}\nA\n${LINE.old}\n`)
    expect(store.getWithWishes(on.item)!.status).toBe('needs_you')
  })

  it('removes one memory line, not another that says the same', async () => {
    await press(null, wish('memory', { old: '- 2026-01-01 Ben pays.', next: '' }))
    expect(readFileSync(memory(), 'utf8')).toBe('# Memory\n\n- 2026-01-02 Ben pays.\n- Old note.\n')
  })

  it.each([true, false])(
    'writes no line twice when Orca stopped between saving and closing, and says it is saved (yes: %s)',
    async (yes) => {
      const on = wish('soul', { old: '', next: 'Be brief.\nBe exact.' })
      const saved = `${readFileSync(soul(), 'utf8')}Be brief.\nBe exact.\n`
      writeFileSync(soul(), saved)
      await press(null, on, yes)
      expect(readFileSync(soul(), 'utf8')).toBe(saved)
      expect(mails[0]!.changes[0]!.event.data.wish).toBe('saved')
    }
  )

  it('writes no line twice after half of what was saved changed since', async () => {
    writeFileSync(soul(), 'Be brief.\nBe exact, always.\n')
    await press(null, wish('soul', { old: '', next: 'Be brief.\nBe exact.' }))
    expect(readFileSync(soul(), 'utf8')).toBe('Be brief.\nBe exact, always.\nBe exact.\n')
    const on = wish('soul', { old: 'Be exact.', next: 'Be exact.\nBe brief.' })
    await expect(press(null, on)).rejects.toThrow('This line has changed since then')
  })

  // A new read op doesn't compile until it is listed here.
  const NO_ITEM = null
  const READS: Record<(typeof BOT_ITEMS_READ_OPS)[number], ((uid: string) => unknown) | null> = {
    get: (uid) => store.get(uid),
    getStatus: (uid) => store.getStatus(uid),
    byNumber: () => store.byNumber(1),
    newestNumber: () => store.newestNumber(),
    links: (uid) => store.links(uid),
    events: (uid) => store.events(uid, 0, 50),
    eventsBefore: (uid) => store.eventsBefore(uid, 0, 50),
    linksTo: () => store.linksTo('file', ['a']),
    itemsLinking: () => store.itemsLinking('file', ['a']),
    activeCleanupHolds: NO_ITEM,
    reportFact: (uid) => store.reportFact(uid),
    itemSlackOrigin: (uid) => store.itemSlackOrigin(uid),
    titleWhen: (uid) => store.titleWhen(uid, 0),
    madeActsFor: (uid) => store.madeActsFor(uid),
    slackIntentsDirty: () => store.slackIntentsDirty(),
    slackIntentsDirtyPage: NO_ITEM,
    slackIntentsOpen: () => store.slackIntentsOpen(),
    slackIntentsForItem: (uid) => store.slackIntentsForItem(uid),
    linkedDispatchRefs: () => store.linkedDispatchRefs(),
    workingDispatchItemUids: () => store.workingDispatchItemUids(),
    list: () => store.list({ botId: BOT.id, statuses: BOT_ITEM_STATUSES, limit: 50 }),
    chatsHoldingItems: () => store.chatsHoldingItems(BOT.id, [SCOUT.chatId]),
    openInChats: () => store.openInChats(BOT.id, [SCOUT.chatId], 50),
    needsYou: () => store.needsYou([BOT.id], Date.now()),
    markFacts: (uid) => store.markFacts(BOT.id, [uid]),
    ownerStatusTargets: (uid) => attempt(() => store.ownerStatusTargets([uid])),
    viewRows: (uid) => store.viewRows([uid], true),
    showRows: (uid) => store.showRows(uid, 0, 50),
    ownerShowRows: (ref) =>
      attempt(() =>
        store.ownerShowRows({
          ref,
          newest: false,
          before: 0,
          after: 0,
          limit: 50,
          recentLimit: 50,
          viewer: '',
          eventsOnly: false,
          wishes: false
        })
      ),
    closes: (uid) => store.closes([{ uid, closedAt: store.getWithWishes(uid)!.closedAt ?? 0 }]),
    nextWaitingCheckBackAt: () => store.nextWaitingCheckBackAt([BOT.id]),
    usageLimitWaitUids: () => store.usageLimitWaitUids(),
    ownerCommentByRequest: (uid) => store.ownerCommentByRequest(uid, 'r'),
    latestEventId: () => store.latestEventId(BOT.id),
    commentAttachmentUploads: NO_ITEM,
    owedCommentAttachmentUploads: NO_ITEM,
    prWatchByPr: NO_ITEM,
    // Orca's own mail to the chat that asked, and the reads that ask for wishes by name.
    owedMail: NO_ITEM,
    getWithWishes: NO_ITEM,
    wishText: NO_ITEM
  }

  it.each(['waiting', 'decided'])(
    'is in no read that does not ask for wishes, while %s',
    async (state) => {
      const on = wish('soul', LINE)
      if (state === 'decided') {
        await press(BEN, on)
      }
      const found = Object.entries(READS).filter(([, read]) =>
        /Friday|Lea|askedBy/.test(JSON.stringify(read?.(on.item)) ?? '')
      )
      expect(found.map(([name]) => name)).toEqual([])
      expect(JSON.stringify(store.getWithWishes('1'))).toContain('Friday deploys')
    }
  )
})

function attempt(read: () => unknown): unknown {
  try {
    return read()
  } catch (error) {
    return String(error)
  }
}
