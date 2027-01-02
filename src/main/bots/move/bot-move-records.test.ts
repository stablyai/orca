import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
import { reseedOffZoneNextRuns } from '../../persistence/scheduling-automations/automation-zone-reseed'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { WebhookHostLedger } from '../../webhooks/webhook-host-ledger'
import {
  WebhookHostService,
  type WebhookHostServiceDeps
} from '../../webhooks/webhook-host-service'
import type { WebhookCloudCalls } from '../../webhooks/webhook-cloud-routes'
import { BotItemsStore } from '../items/bot-items-store'
import { BotLookAroundStore, lookAroundFileIo } from '../look-around/bot-look-around-store'
import { botMemoryHistoryFiles, createBotMemoryHistory } from '../soul-memory/bot-memory-history'
import { BotSalvageStore, salvageFileIo } from '../soul-memory/bot-memory-salvage-store'
import { BotShareRoles } from '../team-share/bot-share-roles'
import { filesHere } from './bot-moved-files'
import type { Bot } from '#shared/bot-types'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import { webhookRuleId } from '#shared/connector-webhook-contract'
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
const move = {
  moveId: 'move',
  botId: 'scout',
  installationId: 'old',
  targetInstallationId: 'here',
  account: 'ada'
}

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
    const removed: string[] = []
    const coming = new Set<string>()
    const signedIn: { as: string | null } = { as: 'ada' }
    const webhookDeps: WebhookHostServiceDeps = {
      userDataPath: files,
      account: () => signedIn.as,
      cloud: () => null,
      automations: { list: () => [], runs: () => [], setTriggers: () => {}, remove: () => {} },
      botFolder: () => null,
      botFolders: () => [],
      botExists: () => true,
      newerAgentBotIds: () => new Set(),
      comingBotIds: () => coming,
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
        }),
        remove: async (id: string) => {
          removed.push(id)
          return { ok: true, value: null }
        }
      } as unknown as WebhookCloudCalls
    }
    /** What has a file of its own, as the next start reads it. */
    const filed = () => ({
      lookAround: new BotLookAroundStore(
        lookAroundFileIo(() => join(files, 'look.json')),
        () => {}
      ),
      salvage: new BotSalvageStore(salvageFileIo(() => join(files, 'salvage.json'))),
      shareRoles: new BotShareRoles({
        file: () => join(files, 'roles.json'),
        bots: () => (name === 'old' ? [scout] : []),
        changed: () => {}
      }),
      sharedHooks: async () => new Set<string>(),
      webhooks: new WebhookHostService(webhookDeps)
    })
    const stores = {
      botItems,
      store: profile,
      actsFor: db.botConversationActsFor,
      memory: { history: history.list, historyMoved: history.moved, append: history.append },
      ...filed()
    }
    return {
      store,
      stores,
      restarted: () => ({ ...stores, ...filed() }),
      ran,
      removed,
      coming,
      signedIn,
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
    // Of an item that another bot has now: kept as it is, it would hide what comes next here.
    itemsSeenBy: { gus: 99 },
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
  // Each would be lost, or stop the move once it is decided.
  for (const newer of [
    { fromTomorrow: 1 },
    { itemsStale: 30 },
    { paused: 'until noon' },
    { shares: [{ kind: 'invite', ...share, until: 5 }] }
  ]) {
    writeFileSync(file, JSON.stringify({ ...sent, settings: { ...sent.settings, ...newer } }))
    await expect(checkMovedRecords(here.stores, 'scout', file)).rejects.toThrow('needs-update')
  }
})

// Else an automation runs twice or never, a thread starts over, or a chat acts for the wrong person.
it('brings its automations with their history, its threads, and whom its chats act for', async () => {
  const { root, old, here } = twoComputers()
  const bot: Bot = { ...scout, folderWorkspaceId: old.home.id }
  const automation = (botId: string, on = old) =>
    on.stores.store.createAutomation({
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
  const before = runs.createAutomationRun({ ...mine, bot: other.bot }, 3)
  const skipped = runs.createAutomationRun(mine, 4, 'event', {
    triggerId: 'hook',
    source: 'webhook',
    event: 'call',
    key: 'old-owner',
    occurredAt: 4,
    text: 'private'
  })
  for (const { id } of [before, skipped]) {
    runs.updateAutomationRun({ runId: id, status: 'skipped_precheck' })
  }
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
  // A reconfigured automation can have attempts made by another owner's bot.
  expect(JSON.stringify(sent.work)).not.toContain('robin')
  expect(new Set(sent.work.admittedRunIds)).toEqual(new Set([made.id, skipped.id]))
  for (const run of sent.work.runs) {
    expect(run).not.toHaveProperty('botIdAtAdmission')
  }
  // To a new owner no conversation goes that came by an account of the old one.
  const telegram = { ...link('cleared'), source: 'telegram' as const, externalId: 'chat-7' }
  old.stores.store.updateFolderWorkspace(old.home.id, {
    externalConversations: [link('cleared'), telegram]
  })
  const handed = await readMovingRecords(old.stores, bot, root, ['cleared'], old.uploads, true)
  expect(handed.work.links.map(({ source }) => source)).toEqual(['slack'])
  expect(handed.work.admittedRunIds).toEqual([made.id])
  expect(handed.work.runs.map(({ id }) => id)).not.toContain(skipped.id)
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
    expect(here.stores.store.listAutomations()).toEqual([])
    const undo = written.keep()
    expect(here.stores.store.listAutomations()).toHaveLength(1)
    if (!tries) {
      // Its bot could not be saved.
      undo()
      expect(here.stores.store.getAutomationRunsSnapshot()).toEqual([])
      expect(here.stores.store.getFolderWorkspaces()[0]!.externalConversations).toEqual([])
    }
  }
  await here.stores.store.flushPendingOrThrowAsync()
  await closeTestStores()
  const again = createSqliteTestStore(Store, { dataFile: here.dataFile })
  expect(again.listAutomations()).toMatchObject([
    { id: mine.id, bot: { botId: 'scout', chat: { sessionId: 'new-chat' } } }
  ])
  expect(again.listAutomations()[0]!.nextRunAt).toBe(mine.nextRunAt)
  const restored = again.getAutomationRunsSnapshot()
  expect(restored).toHaveLength(3)
  expect(restored.find(({ id }) => id === skipped.id)).toMatchObject({
    botIdAtAdmission: 'scout',
    chatSessionId: null,
    status: 'skipped_precheck'
  })
  expect(restored.find(({ id }) => id === before.id)).not.toHaveProperty('botIdAtAdmission')
  expect(again.listAutomationRuns().find(({ id }) => id === made.id)).toMatchObject({
    id: made.id,
    status: 'completed',
    chatSessionId: 'new-chat',
    workspaceId: folderWorkspaceKey(here.home.id)
  })
  for (const run of again.listAutomationRuns()) {
    expect(run).not.toHaveProperty('botIdAtAdmission')
  }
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
  const theirs = { ...mine, id: 'of-robin', bot: { ...mine.bot, botId: 'robin' } }
  const { work } = sent
  for (const foreign of [
    { automations: [...work.automations, theirs] },
    { admittedRunIds: ['not-in-this-move'] },
    { runs: [...work.runs, work.runs[0]] },
    { runs: [{ ...work.runs[0], automationId: 'of-robin' }] },
    { links: [{ ...link('cleared'), bot: { kind: 'bot', botId: 'robin' } }] },
    { links: [link('left-behind')] },
    { actsFor: { 'left-behind': gus } }
  ]) {
    writeFileSync(file, JSON.stringify({ ...sent, work: { ...work, ...foreign } }))
    await expect(checkMovedRecords(here.stores, 'scout', file)).rejects.toThrow('invalid')
  }
  const clash = automation('robin', here)
  const taken = here.stores.store.parts.automations.createAutomationRun(clash, 5)
  writeFileSync(
    file,
    JSON.stringify({ ...sent, work: { ...work, runs: [{ ...work.runs[0], id: taken.id }] } })
  )
  await expect(checkMovedRecords(here.stores, 'scout', file)).rejects.toThrow('invalid')
})

// The saved run is the hour on the old computer's clock; `minutes`: how far that is from UTC.
it.each([
  ['eleven hours behind', 'UTC', 9, 11 * 60, [0, 5, 20], [0, 5, 8], [0, 5, 9]],
  // That night the clock here is put forward, at 7:00 UTC.
  ['at UTC', 'America/New_York', 6, 0, [2, 14, 6], [2, 14, 5], [2, 14, 10]],
  ['nine hours ahead', 'America/New_York', 9, -9 * 60, [2, 14, 0], [2, 13, 23], [2, 14, 13]],
  // An hour that this night leaves out.
  ['at UTC', 'America/New_York', 2, 0, [2, 14, 2], [2, 14, 1], [2, 14, 7]],
  // And one that is there twice.
  ['at UTC', 'America/New_York', 6, 0, [10, 7, 6], [10, 7, 5], [10, 7, 11]],
  // One that the night over there left out, so it ran an hour later.
  ['four hours behind', 'UTC', 2, 4 * 60, [2, 14, 7], [2, 14, 1], [2, 14, 2]],
  // Here that day begins at 1 AM: the run stays on it.
  ['at UTC', 'America/Havana', 0.5, 0, [2, 14, 0, 30], [2, 13, 22], [2, 14, 5, 30]]
] as const)(
  'runs a daily automation that day where the old computer was %s and this one is in %s, at hour %d',
  (_where, zone, hour, minutes, saved, at, due) => {
    vi.stubEnv('TZ', zone)
    onTestFinished(() => void vi.unstubAllEnvs())
    const { stores } = twoComputers().old
    const daily = stores.store.createAutomation({
      name: 'Each morning',
      prompt: 'Look',
      agentId: 'claude',
      bot: { botId: 'scout', runsIn: 'new', resultsTo: 'none' },
      projectId: '',
      workspaceMode: 'existing',
      timezone: 'UTC',
      rrule: `FREQ=DAILY;BYHOUR=${Math.floor(hour)};BYMINUTE=${(hour % 1) * 60}`,
      dtstart: Date.UTC(2026, 0, 1)
    })
    const nextRunAt = Date.UTC(2027, ...saved)
    const clocks = { [daily.id]: minutes }
    const { automations } = reseedOffZoneNextRuns(
      [{ ...daily, nextRunAt }],
      'desktop',
      Date.UTC(2027, ...at),
      clocks
    )
    expect(automations[0]!.nextRunAt).toBe(Date.UTC(2027, ...due))
  }
)

// Five hours behind, the first run was over there; here it would come again. The third is not over yet.
// In the last, the night over there left out 2 AM, so the run was saved for 3 AM.
const SPRING = 69 * 24
it.each([
  ['0 9,15 * * 1', 5, 20, 14.5, 15],
  ['0 1,22 * * 1', 5, 27, 14.5, 22],
  ['0 9,15 * * 1', 5, 14, 8.5, 9],
  ['0 1,2 * * 0', 4, SPRING + 7, SPRING + 6.5, SPRING + 2]
])(
  'keeps the same run of a day that has two: %s, %d hours behind',
  (rrule, behind, saved, at, due) => {
    vi.stubEnv('TZ', 'UTC')
    onTestFinished(() => void vi.unstubAllEnvs())
    const { store } = twoComputers().old.stores
    const made = store.createAutomation({
      name: 'Each Monday',
      prompt: 'Look',
      agentId: 'claude',
      bot: { botId: 'scout', runsIn: 'new', resultsTo: 'none' },
      projectId: '',
      workspaceMode: 'existing',
      timezone: 'UTC',
      rrule,
      dtstart: Date.UTC(2026, 0, 1)
    })
    const mondays = { ...made, nextRunAt: Date.UTC(2027, 0, 4, saved) }
    const { automations } = reseedOffZoneNextRuns(
      [mondays],
      'desktop',
      Date.UTC(2027, 0, 4, 0, at * 60),
      {
        [mondays.id]: behind * 60
      }
    )
    expect(automations[0]!.nextRunAt).toBe(Date.UTC(2027, 0, 4, due))
  }
)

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
  // The calls were sent to its old owner, and what it found was on their computer.
  const handed = await readMovingRecords(old.stores, scout, root, ['old-chat'], old.uploads, true)
  expect(handed.files).toEqual({
    memory: sent.files.memory,
    salvage: sent.files.salvage,
    team,
    look: { runs: [], suggestions: [], dismissals: [] }
  })
  writeFileSync(file, JSON.stringify(sent))
  await checkMovedRecords(here.stores, 'scout', file)
  const robins = { ...hook, hookId: 'wh_dddddddddddddddd', botId: 'robin' }
  const theirs = { ...call('theirs'), hookId: robins.hookId, automationId: 'robins' }
  here.stores.webhooks.putMoved(
    { hooks: [robins], calls: [{ ...theirs, state: 'received', updatedAt: 1 }] },
    root,
    'earlier'
  )
  here.coming.add('scout')
  const { live } = await writeMovedRecords(
    here.stores,
    move,
    file,
    { 'old-chat': 'new-chat' },
    here.home.id,
    here.uploads
  )
  expect(ledgerOf(here).calls()).toHaveLength(3)
  // Orca stopped before the bot was saved: its next start neither runs a call nor deletes the hook.
  here.stores.webhooks.arrived()
  await vi.waitFor(() => expect(here.ran).toEqual(['robins']))
  await here.stores.webhooks.start()
  await here.stores.webhooks.lifecyclePending(hookId)
  expect([here.ran, here.removed]).toEqual([['robins'], [robins.hookId]])
  here.coming.clear()
  live()
  await vi.waitFor(() => expect(here.ran).toEqual(['robins', 'auto']))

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
  // It comes back without a team, and this file still has the one of its last stay.
  const alone = { ...sent.files, team: undefined, webhooks: undefined }
  await filesHere(here.stores, 'scout', alone, root, 'later')
  expect(here.stores.shareRoles.teamOf('scout')).toBeUndefined()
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
  // Each would take another bot's webhook, or lose this one's.
  const refused = async (webhooks: unknown, stores: typeof here.stores | object = here.stores) => {
    writeFileSync(file, JSON.stringify({ ...sent, files: { ...sent.files, webhooks } }))
    const checked = checkMovedRecords({ ...here.stores, ...stores }, 'scout', file)
    await expect(checked).rejects.toThrow('invalid')
  }
  const its = { hooks: [{ ...hook, hookId, botId: 'scout' }], calls: [] }
  await refused({ ...its, hooks: [{ ...hook, hookId, botId: 'robin' }] })
  await refused({
    ...its,
    calls: [{ ...call('x'), hookId: 'wh_bbbbbbbbbbbbbbbb', state: 'received', updatedAt: 1 }]
  })
  await refused(its, { webhooks: null })
  // Nor are they left out of a move that was decided before Orca started again without Orca Cloud.
  const without = { ...here.stores, webhooks: null }
  const decided = writeMovedRecords(without, move, file, {}, here.home.id, here.uploads)
  await expect(decided).rejects.toThrow('invalid')
  here.stores.webhooks.putMoved({ hooks: [robins], calls: [] }, root, 'earlier')
  await refused({ hooks: [{ ...robins, botId: 'scout' }], calls: [] })
  // The same move writes them again: a call that came here in between was confirmed, and stays.
  const late = { ...hook, hookId: 'wh_eeeeeeeeeeeeeeee', botId: 'scout' }
  const callsAfter = (name: string, moveId: string) => {
    const taken = { ...call(name), hookId: late.hookId, state: 'received' as const, updatedAt: 1 }
    here.stores.webhooks.putMoved({ hooks: [late], calls: [taken] }, root, moveId)
    return ledgerOf(here)
      .calls()
      .filter((each) => each.hookId === late.hookId)
  }
  expect(callsAfter('first', 'one')).toHaveLength(1)
  expect(callsAfter('second', 'one')).toHaveLength(2)
  expect(callsAfter('third', 'two')).toHaveLength(1)
  here.signedIn.as = null
  await refused(its)
  here.coming.add('scout')
  await here.stores.webhooks.start()
  here.coming.clear()
  expect(() => here.stores.webhooks.putMoved(its, root, 'earlier')).toThrow('unreadable')
  // A call for its automation that came by another bot's hook, and hasn't run.
  const shared = { ...call('shared'), hookId: 'wh_bbbbbbbbbbbbbbbb', automationId: 'routed' }
  old.stores.webhooks.putMoved(
    {
      hooks: [{ ...hook, hookId: shared.hookId, botId: 'robin' }],
      calls: [
        { ...shared, state: 'waiting_capacity', updatedAt: 1 },
        // One that is over holds nothing up.
        {
          ...shared,
          callId: call('over').callId,
          automationId: 'auto',
          state: 'refused',
          updatedAt: 1
        }
      ]
    },
    root,
    'earlier'
  )
  expect(old.stores.webhooks.moving('scout', new Set(['routed']))).toBe('waits')
  expect(old.stores.webhooks.moving('scout', new Set(['auto']))).toMatchObject({ calls: [{}, {}] })
  old.signedIn.as = null
  expect(old.stores.webhooks.moving('scout', new Set())).toBeNull()
  // A write that failed keeps the move open instead of ending it without what it brought.
  const full = new BotLookAroundStore(
    { read: () => null, write: () => Promise.reject(new Error('disk full')) },
    () => {}
  )
  full.update('scout', () => ({ state: look, result: undefined }))
  await expect(full.flushed()).rejects.toThrow('disk full')
})

// Each would go along as if the bot had nothing of it, or stop Orca's start.
it.each([
  'look.json',
  'roles.json',
  'webhook-host.json',
  'webhook-host-newer-agents.json',
  'salvage.json'
])('does not move from or to a computer whose %s can not be read', async (name) => {
  const { root, old, here } = twoComputers()
  const { id: folderWorkspaceId } = old.home
  const bot = { ...scout, folderWorkspaceId }
  const hookId = 'wh_aaaaaaaaaaaaaaaa'
  old.stores.store.createAutomation({
    name: 'On a call',
    prompt: 'Look',
    agentId: 'claude',
    bot: { botId: 'scout', runsIn: 'new', resultsTo: 'none' },
    projectId: '',
    workspaceMode: 'existing',
    timezone: 'UTC',
    ...EVENT_ONLY_SCHEDULE,
    on: [{ id: webhookRuleId(hookId), source: 'webhook', event: 'call', rev: 1 }]
  })
  old.stores.webhooks.putMoved(
    {
      hooks: [{ hookId, automationId: 'auto', botId: 'scout', epoch: 1, state: 'live' }],
      calls: []
    },
    root,
    'earlier'
  )
  const read = (stores: typeof old.stores) => readMovingRecords(stores, bot, root, [], old.uploads)
  const file = join(root, 'records.json')
  writeFileSync(file, JSON.stringify(await read(old.stores)))
  await checkMovedRecords(here.stores, 'scout', file)
  for (const { files } of [old, here]) {
    writeFileSync(join(files, name), '{')
  }
  await expect(read(old.restarted())).rejects.toThrow()
  await expect(checkMovedRecords(here.restarted(), 'scout', file)).rejects.toThrow()
  // Nor is the file written over when the move was decided before Orca started again.
  const late = writeMovedRecords(here.restarted(), move, file, {}, here.home.id, here.uploads)
  await expect(late).rejects.toThrow()
  expect(readFileSync(join(here.files, name), 'utf8')).toBe('{')
})
