import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import type { BotGroup } from '../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { UnreadableBotGroupError } from '../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { selectOwnedMail } from '../runtime/orchestration/structured-mail-owner-narrowing'
import { SortStampsProducer } from '../runtime/sidebar-inputs/temporal/sort-stamps-producer'
import { WorkspaceViewers } from '../runtime/sidebar-inputs/temporal/workspace-viewers'
import { resumeBotGroupReplies } from './bot-group-latest'
import { botMailOwner, runtimeBotGroups } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { groupTurnSnapshot } from './bot-journal-submission.test-fixture'
import { botSessionHooks } from './bot-turn-ended'

vi.mock('node:timers/promises', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  setTimeout: async () => {}
}))

vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({
      operationSent: async () => true,
      operationWindow: async ({ turnIds: [id] }: { turnIds: string[] }) => ({
        snapshot: groupTurnSnapshot(id, 'success', {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Ready' }]
        })
      })
    })
  })
}))

const busy = (): never => {
  throw new Error('SQLITE_BUSY')
}

function room(id = 'release'): BotGroup {
  return {
    id,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: 'release',
    folderWorkspaceId: `home-${id}`,
    createdAt: 0,
    replyMode: { kind: 'all' },
    members: [{ botId: 'scout', sessionId: `bot-group-member-${id}` }]
  }
}

function setup(ports: object = {}) {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const runtime = {
    bots: { enabled: () => true, list: () => [{ id: 'scout', name: 'Scout' }] },
    getOrchestrationDb: () => db,
    getExistingOrchestrationDbForReceipts: () => db,
    notifyBotGroupsChanged: () => {},
    ...ports
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tests supply only the room lifecycle and notification ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  function append(group: BotGroup) {
    const {
      id,
      members: [member]
    } = group
    store.put(group)
    return store.append(
      {
        id,
        groupId: id,
        author: { kind: 'owner' },
        text: 'Check',
        createdAt: 1,
        turns: [{ ...member, botName: 'Scout', agent: 'claude', avatar: null, operationId: id }]
      },
      new Map([[id, 'context']])
    )
  }
  return { db, groups, store, append }
}

it('rejects another room stored under the requested key before deletion or admission', () => {
  const { db, groups, store, append } = setup()
  const group = room()
  append({ ...group, id: 'stale' })
  store.put(group)
  db.db.prepare("UPDATE bot_groups SET record = ? WHERE id = 'stale'").run(JSON.stringify(group))
  expect(() => store.get('stale')).toThrow(UnreadableBotGroupError)
  expect(() => groups.assertQueuedMessageAllowed(group.members[0].sessionId, 'stale')).toThrow(
    UnreadableBotGroupError
  )
  expect(store.get(group.id)).toEqual(group)
  expect(store.message('stale')?.turns[0].error).toBeUndefined()
})

it('recovers only verified rooms and preserves unreadable rows until repair', async () => {
  const { db, groups, store, append } = setup()
  for (const id of ['json', 'schema', 'copy', 'deleted', 'release']) {
    const group = room(id)
    const post = append(group)
    if (id === 'deleted') {
      db.db.exec("DELETE FROM bot_groups WHERE id = 'deleted'")
    }
    store.reserveReplyIntent({
      groupId: id,
      threadId: undefined,
      sessionId: group.members[0].sessionId,
      turnId: id,
      after: post.sequence,
      reply: store.reserveReplyOrder(),
      endedAt: 20
    })
  }
  const damage = db.db.prepare('INSERT OR REPLACE INTO bot_groups VALUES (?, ?)')
  damage.run('json', '{')
  damage.run('schema', JSON.stringify({ ...room('schema'), revision: 0 }))
  damage.run('copy', JSON.stringify(room()))
  const recover = async () => {
    groups.resumePending(() => true)
    await resumeBotGroupReplies(groups, () => true)
    await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  }
  await recover()
  expect(store.message('release')?.turns[0].reply).toBe('Ready')
  expect(store.pendingReplyIntents(0).map((i) => i.groupId)).toEqual(['json', 'schema', 'copy'])
  expect(
    store
      .pending()
      .map(({ message }) => message.id)
      .sort()
  ).toEqual(['copy', 'json', 'schema'])
  for (const id of ['json', 'schema', 'copy']) {
    expect(store.message(id)?.turns[0].error).toBeUndefined()
    store.put(room(id))
  }
  await recover()
  expect(store.pending()).toEqual([])
  expect(store.pendingReplyIntents(0)).toEqual([])
  expect(store.message('json')?.turns[0].reply).toBe('Ready')
})

it('reoffers the same item mailbox after contention during narrowing and its first reoffer', async () => {
  const group = room()
  const sessionId = group.members[0].sessionId
  const mailboxHandle = 'run:release'
  const reoffered = Promise.withResolvers<string[]>()
  const { db, groups, store } = setup({
    redriveVerifiedGroupMail: (session: string, handles: ReadonlySet<string>) => {
      for (const handle of handles) {
        const messages = offer(session, handle)
        if (messages.length) {
          reoffered.resolve(messages.map(({ id }) => id))
        }
      }
    }
  })
  store.put(group)
  const mail = db.insertMessage({
    from: BOT_ITEM_MAIL_SENDER,
    orcaAuthored: 'item-mail',
    to: mailboxHandle,
    subject: 'Check'
  })
  const host = botMailOwner(groups.runtime)
  function offer(session: string, handle: string) {
    return selectOwnedMail(
      { host, getMessageWaiters: () => undefined },
      {
        db,
        sessionId: session,
        mailboxHandle: handle,
        offerable: () => true,
        reservedTypes: undefined
      }
    )
  }
  const lookup = store.memberOf.bind(store)
  vi.spyOn(store, 'memberOf')
    .mockImplementationOnce(lookup)
    .mockImplementationOnce(busy)
    .mockImplementationOnce(lookup)
    .mockImplementationOnce(busy)
  expect(offer(sessionId, mailboxHandle)).toEqual([])
  expect(db.getUndeliveredUnreadMessages(mailboxHandle).map(({ id }) => id)).toEqual([mail.id])
  expect(await reoffered.promise).toEqual([mail.id])
})

it.each(['tie', 'replyTie'])('keeps the latest preview after reopening an extreme %s', (field) => {
  const { db, store } = setup()
  const group = room()
  store.put(group)
  const latest = { authorName: 'Scout', text: 'Ready', at: 10 }
  db.db
    .prepare('INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?)')
    .run(
      group.id,
      JSON.stringify({ ...latest, sequence: 1, tie: 10, [field]: 8_640_000_000_000_000 })
    )
  const reopened = new BotGroupStore(db)
  const older = reopened.reserveReplyOrder()
  const newer = reopened.reserveReplyOrder()
  expect(reopened.setLatest(group.id, latest, { after: 1, reply: newer })).toBe(true)
  expect(
    reopened.setLatest(group.id, { ...latest, text: 'Late' }, { after: 1, reply: older })
  ).toBe(false)
  expect(new BotGroupStore(db).reserveReplyOrder()).toBeGreaterThan(newer)
})

function contendedReply() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-room-news-'))
  testState.dir = dir
  onTestFinished(async () => {
    vi.useRealTimers()
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  })
  const store = createStore()
  const project = store.createProjectGroup({
    name: 'Bots',
    parentPath: dir,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({ projectGroupId: project.id, folderPath: dir })
  const key = folderWorkspaceKey(folder.id)
  const workspaceViewers = new WorkspaceViewers(Date.now)
  const sortStamps = new SortStampsProducer({
    store: () => store,
    isWriteFenced: () => false,
    onClientEvent: () => () => {},
    isViewing: (id) => workspaceViewers.isViewing(id, null),
    onStampsWritten: () => {},
    now: () => Date.now()
  })
  const { groups, db, append } = setup({
    sidebarFacts: { sortStamps, workspaceViewers },
    requireStore: () => store
  })
  const group = { ...room(), folderWorkspaceId: folder.id }
  append(group)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(2_000_000_000_000)
  vi.spyOn(db, 'listBotGroups').mockImplementationOnce(busy).mockImplementationOnce(busy)
  vi.spyOn(db, 'reserveBotGroupReplyIntent').mockImplementationOnce(busy)
  botSessionHooks(groups.runtime).turnReplied(group.members[0].sessionId, group.id)
  vi.setSystemTime(2_000_000_100_000)
  const published = vi.waitFor(() => {
    expect(groups.store.listing()[0].latest?.text).toBe('Ready')
    expect(groups.store.pendingReplyIntents(0)).toEqual([])
  })
  return { workspaceViewers, key, store, folder, published }
}

it('stamps the original event time when reply membership is busy', async () => {
  const { folder, published } = contendedReply()
  await published
  expect(folder).toMatchObject({ isUnread: true, lastActivityAt: 2_000_000_000_000 })
})

it('respects an explicit read before reply membership recovers', async () => {
  const { store, folder, published } = contendedReply()
  store.updateFolderWorkspace(folder.id, { isUnread: false })
  await published
  expect(folder.isUnread).toBe(false)
})

it('remembers a phone view closed before reply membership recovers', async () => {
  const { workspaceViewers, key, folder, published } = contendedReply()
  workspaceViewers.openPhoneSession(key)()
  await published
  expect(folder.isUnread).toBe(false)
})

it('remembers a desktop view closed before reply membership recovers', async () => {
  const { workspaceViewers, key, folder, published } = contendedReply()
  workspaceViewers.reportClientView('window', {
    workspaceIds: [key],
    tabIds: [],
    presentForMs: null
  })
  workspaceViewers.dropClient('window')
  await published
  expect(folder.isUnread).toBe(false)
})
