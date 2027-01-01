import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { movedUploadIds } from '../../native-chat/agent-session-journal/forks/chat-move-paths'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { WebhookHostLedger } from '../../webhooks/webhook-host-ledger'
import { WebhookHostService } from '../../webhooks/webhook-host-service'
import type { WebhookCloudCalls } from '../../webhooks/webhook-cloud-routes'
import { BotItemsStore } from '../items/bot-items-store'
import { BotLookAroundStore, lookAroundFileIo } from '../look-around/bot-look-around-store'
import { botMemoryHistoryFiles, createBotMemoryHistory } from '../soul-memory/bot-memory-history'
import { BotSalvageStore, salvageFileIo } from '../soul-memory/bot-memory-salvage-store'
import { BotShareRoles } from '../team-share/bot-share-roles'
import type { Bot } from '#shared/bot-types'
import {
  checkMovedRecords,
  openMovedCards,
  readMovingRecords,
  writeMovedRecords
} from './bot-move-records'

const scout: Bot = {
  id: 'scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'home',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}
const move = { moveId: 'move', botId: 'scout', installationId: 'old', targetInstallationId: 'here' }

// Passed over, the cards would stay the old computer's for good: nothing asks for them again.
it('fails, to be tried again, while this computer cannot say its id', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-move-records-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const opened: string[] = []
  const store = { openMovedCards: async (_bot: string, host: string) => void opened.push(host) }
  const botItems = { existingStore: async () => store, eachCardDrain: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the step only opens cards and tells the drains
  const items = botItems as unknown as Parameters<typeof openMovedCards>[0]
  const open = () => openMovedCards(items, 'b')
  const file = join(root, 'not-a-folder')
  writeFileSync(file, '')
  installFakeAppEnvironment({ getPath: () => join(file, 'profile') })
  initOrcaProfilePaths()
  await expect(open()).rejects.toThrow('bot_move_no_host')
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
  await open()
  expect(opened).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)])
})

/** A bot's items on the computer it leaves, and on the one it goes to. */
function twoComputers() {
  const root = mkdtempSync(join(tmpdir(), 'orca-move-pictures-'))
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
  const computer = (name: string) => {
    const store = BotItemsStore.open(join(root, `${name}.sqlite`))
    const numbers = { saw: () => {} }
    const existingStore = async () => store
    const chatRootOf = (id: string) => (id === 'cleared' ? 'root' : id)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the steps read only these
    const botItems = {
      existingStore,
      store: () => store,
      numbers,
      chatRootOf
    } as unknown as Parameters<typeof writeMovedRecords>[0]['botItems']
    const db = new OrchestrationDb(':memory:')
    const dataFile = join(root, name, 'orca-data.json')
    const profile = createSqliteTestStore(Store, { dataFile })
    const group = profile.createProjectGroup({
      name: 'Bots',
      parentPath: root,
      createdFrom: 'manual'
    })
    const home = profile.createFolderWorkspace({ projectGroupId: group.id, folderPath: root })
    const files = join(root, name)
    const history = createBotMemoryHistory(botMemoryHistoryFiles(() => join(files, 'history')))
    const ran: string[] = []
    const webhooks = new WebhookHostService({
      userDataPath: files,
      account: () => 'ada',
      cloud: () => null,
      automations: { list: () => [], runs: () => [], setTriggers: () => {}, remove: () => {} },
      botFolder: () => null,
      botFolders: () => [],
      botExists: () => true,
      newerAgentBotIds: () => new Set(),
      bot: () => undefined,
      notifyOwner: () => {},
      runForEvent: async (automationId) => {
        ran.push(automationId)
        return null
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a waiting call only reads its words
      routes: {
        envelope: async () => ({
          ok: true,
          value: { headers: {}, body: { kind: 'text', value: 'x' } }
        })
      } as unknown as WebhookCloudCalls
    })
    const stores = {
      botItems,
      store: profile,
      actsFor: db.botConversationActsFor,
      lookAround: new BotLookAroundStore(
        lookAroundFileIo(() => join(files, 'look.json')),
        () => {}
      ),
      memory: { history: history.list, historyMoved: history.moved, append: history.append },
      salvage: new BotSalvageStore(salvageFileIo(() => join(files, 'salvage.json'))),
      shareRoles: new BotShareRoles({
        file: () => join(files, 'roles.json'),
        bots: () => (name === 'old' ? [scout] : []),
        changed: () => {}
      }),
      webhooks
    }
    return {
      store,
      stores,
      ran,
      files,
      db,
      home,
      dataFile,
      uploads: join(root, name, 'agent-session-attachments')
    }
  }
  const [old, here] = [computer('old'), computer('here')]
  onTestFinished(async () => {
    await closeTestStores()
    for (const { store, stores, db } of [old, here]) {
      stores.webhooks.stop()
      store.dispose()
      db.close()
    }
    rmSync(root, { recursive: true, force: true })
  })
  return { root, old, here }
}

// Else a picture in a comment points at a folder of the computer the bot left.
it('leads the pictures in item comments to where they lie here', async () => {
  const { root, old, here } = twoComputers()
  const upload = '10000000-0000-0000-0000-000000000001'
  mkdirSync(join(old.uploads, upload), { recursive: true })
  const path = join(old.uploads, upload, 'a b.png')
  // One name begins like the other, and a third is half written.
  for (const name of ['a b.png', 'a', '.upload.part']) {
    writeFileSync(join(old.uploads, upload, name), 'pixels')
  }
  const by = { kind: 'bot', botId: 'scout', chatId: 'chat' } as const
  const item = { ownerBotId: 'scout', chatId: 'chat', title: 'Look', status: 'working' } as const
  const { uid } = old.store.add({ ...item, source: { kind: 'chat', title: null }, links: [] }, by)
  const images = [{ path, name: 'a b.png', bytes: 6 }]
  old.store.ownerComment(uid, `See "${path}"`, { kind: 'owner' }, images)
  const records = await readMovingRecords(old.stores, scout, root, ['chat'], old.uploads)
  const file = join(root, 'records.json')
  writeFileSync(file, JSON.stringify(records))
  await writeMovedRecords(here.stores, move, file, { chat: 'new-chat' }, here.home.id, here.uploads)
  const comment = here.store.events(uid, 0, 50).find(({ kind }) => kind === 'commented')!
  const there = join(here.uploads, movedUploadIds('move', [upload]).get(upload)!, 'a b.png')
  expect(comment.data).toMatchObject({ text: `See "${there}"`, images: [{ path: there }] })
  expect(records.uploads.names).toEqual({ [upload]: ['a b.png', 'a'] })
})

// Else what its people had read is unread, its Home Chat is lost, or a sign-in points at nothing.
it('brings the settings, with its chats and events as they are called here', async () => {
  const { root, old, here } = twoComputers()
  const by = { kind: 'bot', botId: 'scout', chatId: 'chat' } as const
  const item = { chatId: 'chat', title: 'Look', status: 'working' } as const
  const source = { kind: 'chat', title: null } as const
  for (let n = 0; n < 3; n++) {
    here.store.add({ ...item, ownerBotId: 'other', source, links: [] }, by)
  }
  const { uid } = old.store.add({ ...item, ownerBotId: 'scout', source, links: [] }, by)
  const share = { shareId: 's', email: 'gus@example.com', addedAt: 1 }
  const bot: Bot = {
    ...scout,
    paused: true,
    members: [{ id: 'U1', name: 'Mira' }],
    slack: { appId: 'A1', teamId: 'T1' },
    google: true,
    projectId: 'project',
    chatSessionId: 'chat',
    homePermissionFollowed: { chat: 'picked', gone: 'own' },
    shares: [
      { kind: 'account', accountId: 'gus', ...share, homeSessionId: 'his', homeStartedAt: 5 },
      { kind: 'invite', ...share, shareId: 't' }
    ],
    itemsSeen: 1,
    itemsCleared: 0,
    itemsSeenBy: { gus: 1 },
    itemActivityMarks: { [uid]: { seen: 1 } }
  }
  const file = join(root, 'records.json')
  const sent = await readMovingRecords(old.stores, bot, root, ['chat', 'his'], old.uploads)
  writeFileSync(file, JSON.stringify(sent))
  await checkMovedRecords(here.stores, 'scout', file)
  const ids = { chat: 'new-chat', his: 'new-his' }
  const bring = async () =>
    (await writeMovedRecords(here.stores, move, file, ids, here.home.id, here.uploads)).settings
  const settings = await bring()
  const [added] = here.store.events(uid, 0, 50)
  const event = added!.id
  expect(event).toBeGreaterThan(1)
  expect(settings).toMatchObject({
    paused: true,
    members: bot.members,
    slack: bot.slack,
    chatSessionId: 'new-chat',
    homePermissionFollowed: { 'new-chat': 'picked' },
    shares: [{ accountId: 'gus', homeSessionId: 'new-his', homeStartedAt: 5 }, { kind: 'invite' }],
    itemsSeen: event,
    itemsCleared: 0,
    itemsSeenBy: { gus: event },
    itemActivityMarks: { [uid]: { seen: event } }
  })
  for (const field of ['id', 'name', 'folder', 'folderWorkspaceId', 'google', 'projectId']) {
    expect(settings).not.toHaveProperty(field)
  }
  expect(await bring()).toEqual(settings)
  const newer = { ...sent, settings: { ...sent.settings, fromTomorrow: 1 } }
  writeFileSync(file, JSON.stringify(newer))
  await expect(checkMovedRecords(here.stores, 'scout', file)).rejects.toThrow('needs-update')
})

// Else an automation runs twice or never, a thread starts over, or a chat acts for the wrong person.
it('brings its automations with their history, its threads, and whom its chats act for', async () => {
  const { root, old, here } = twoComputers()
  const bot: Bot = { ...scout, folderWorkspaceId: old.home.id }
  const automation = (botId: string) =>
    old.stores.store.createAutomation({
      name: `Each morning for ${botId}`,
      prompt: 'Look',
      agentId: 'claude',
      bot: { botId, runsIn: 'chat', chat: { sessionId: 'cleared' }, resultsTo: 'chat' },
      projectId: '',
      workspaceMode: 'existing',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000
    })
  const runs = old.stores.store.parts.automations
  const mine = automation('scout')
  const other = automation('robin')
  const made = runs.createAutomationRun(mine, 5)
  runs.createAutomationRun(other, 5)
  runs.updateAutomationRun({
    runId: made.id,
    status: 'completed',
    sessionKind: 'chat',
    chatSessionId: 'cleared',
    workspaceId: folderWorkspaceKey(old.home.id)
  })
  const link = (sessionId: string) => ({
    source: 'slack' as const,
    externalId: `T1:C1:${sessionId}`,
    sessionId,
    paneKey: chatPaneKey(sessionId),
    agent: 'claude' as const,
    bot: { kind: 'bot' as const, botId: 'scout' },
    createdAt: 1
  })
  old.stores.store.updateFolderWorkspace(old.home.id, {
    externalConversations: [link('cleared'), link('left-behind')]
  })
  const gus = { actsFor: [{ kind: 'unknown' as const }], automationId: mine.id }
  old.stores.actsFor.recordBotConversationActsFor('root', gus)

  const file = join(root, 'records.json')
  const sent = await readMovingRecords(old.stores, bot, root, ['cleared'], old.uploads)
  writeFileSync(file, JSON.stringify(sent))
  await checkMovedRecords(here.stores, 'scout', file)
  const ids = { cleared: 'new-chat' }
  for (let tries = 0; tries < 2; tries++) {
    const written = await writeMovedRecords(
      here.stores,
      move,
      file,
      ids,
      here.home.id,
      here.uploads
    )
    expect(here.stores.store.listAutomations()).toHaveLength(tries)
    written.keep()
  }
  await here.stores.store.flushPendingOrThrowAsync()
  await closeTestStores()
  const again = createSqliteTestStore(Store, { dataFile: here.dataFile })
  expect(again.listAutomations()).toMatchObject([
    { id: mine.id, bot: { botId: 'scout', chat: { sessionId: 'new-chat' } } }
  ])
  expect(again.listAutomations()[0]!.nextRunAt).toBe(mine.nextRunAt)
  expect(again.listAutomationRuns()).toMatchObject([
    {
      id: made.id,
      status: 'completed',
      chatSessionId: 'new-chat',
      workspaceId: folderWorkspaceKey(here.home.id)
    }
  ])
  const [home] = again.getFolderWorkspaces()
  expect(home!.externalConversations).toEqual([
    {
      ...link('cleared'),
      sessionId: 'new-chat',
      paneKey: chatPaneKey('new-chat')
    }
  ])
  expect(here.stores.actsFor.getBotConversationActsFor('new-chat')).toEqual(gus)
  const copied = { ...here.stores, store: again }
  await expect(checkMovedRecords(copied, 'robin', file)).rejects.toThrow('invalid')
  await checkMovedRecords(copied, 'scout', file)
})

// Else what it found comes again, an Undo is gone, its team loses it, or an accepted call never runs.
it('brings what lies in files of its own, and runs the calls its webhooks took', async () => {
  const { root, old, here } = twoComputers()
  const hookId = 'wh_aaaaaaaaaaaaaaaa'
  const call = (name: string) => ({
    callId: `call_${name.padEnd(20, '0')}`,
    hookId,
    automationId: 'auto',
    triggerId: `wh-${hookId}`,
    occurredAt: 1_800_000_000_000,
    epoch: 1
  })
  const ledgerOf = ({ files }: typeof old) =>
    new WebhookHostLedger(
      files,
      () => 'ada',
      () => new Set()
    )
  const ledger = ledgerOf(old)
  const hook = { automationId: 'auto', epoch: 1, state: 'live' } as const
  ledger.saveHook({ ...hook, hookId, botId: 'scout' })
  ledger.saveHook({ ...hook, hookId: 'wh_bbbbbbbbbbbbbbbb', botId: 'robin' })
  ledger.receive(call('waits'), 1)
  ledger.receive(call('ran'), 1)
  const { callId } = call('ran')
  ledger.bind(callId, { file: join(root, 'scout', 'webhook-calls', 'ran') })
  ledger.update(callId, { state: 'completed', runId: 'run' }, 2)

  const look = {
    runs: [{ sessionId: 'look', startedAt: 1 }],
    suggestions: [],
    dismissals: [{ title: 'Tidy the docs', at: 1 }]
  }
  old.stores.lookAround.update('scout', () => ({ state: look, result: undefined }))
  const made = { added: [{ line: '- likes tea', after: null }], removed: [] }
  const by = { kind: 'chat', sessionId: 'old-chat', source: null } as const
  await old.stores.memory.append('scout', by, made)
  await old.stores.salvage.recordMoved('scout', '2026-12', ['- old line'], 1)
  const team = {
    key: 'k',
    orgId: 'o',
    teamName: 'Acme',
    ownerId: 'ada',
    readAt: 1_800_000_000_000,
    people: [{ accountId: 'gus', role: 'member' as const }]
  }
  await old.stores.shareRoles.saveTeams(new Map([['scout', team]]))

  const file = join(root, 'records.json')
  const sent = await readMovingRecords(old.stores, scout, root, ['old-chat'], old.uploads)
  writeFileSync(file, JSON.stringify(sent))
  await checkMovedRecords(here.stores, 'scout', file)
  const { keep } = await writeMovedRecords(
    here.stores,
    move,
    file,
    { 'old-chat': 'new-chat' },
    here.home.id,
    here.uploads
  )
  expect(ledgerOf(here).calls()).toEqual([])
  keep()
  await vi.waitFor(() => expect(here.ran).toEqual(['auto']))

  // What a restart reads.
  const again = new BotLookAroundStore(
    lookAroundFileIo(() => join(here.files, 'look.json')),
    () => {}
  )
  expect([again.get('scout'), again.botOfLook('look')]).toMatchObject([look, 'scout'])
  expect(await here.stores.memory.history('scout')).toMatchObject([
    { by: { ...by, sessionId: 'new-chat' }, change: made }
  ])
  const salvaged = new BotSalvageStore(salvageFileIo(() => join(here.files, 'salvage.json')))
  expect(await salvaged.get('scout')).toEqual(sent.files.salvage)
  expect(Object.keys(sent.files.salvage.sources)).toHaveLength(1)
  expect(here.stores.shareRoles.teamOf('scout')).toEqual(team)
  const taken = ledgerOf(here)
  expect(taken.hooks()).toMatchObject([{ hookId, botId: 'scout' }])
  expect(taken.call(callId)?.file).toBe(join(root, 'webhook-calls', `${callId}.untrusted.json`))

  // One entry a file's own schema doesn't know would cost every bot here theirs.
  for (const newer of [
    { look: { ...look, suggestions: [{ status: 'snoozed' }] } },
    { webhooks: { hooks: [{ state: 'snoozed' }], calls: [] } }
  ]) {
    writeFileSync(file, JSON.stringify({ ...sent, files: { ...sent.files, ...newer } }))
    await expect(checkMovedRecords(here.stores, 'scout', file)).rejects.toThrow('needs-update')
  }
})
