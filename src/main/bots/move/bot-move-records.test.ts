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
import { reseedOffZoneNextRuns } from '../../persistence/scheduling-automations/automation-zone-reseed'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from '../items/bot-items-store'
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
    const stores = { botItems, store: profile, actsFor: db.botConversationActsFor }
    return {
      store,
      stores,
      db,
      home,
      dataFile,
      uploads: join(root, name, 'agent-session-attachments')
    }
  }
  const [old, here] = [computer('old'), computer('here')]
  onTestFinished(async () => {
    await closeTestStores()
    for (const { store, db } of [old, here]) {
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
  const theirs = { ...mine, id: 'of-robin', bot: { ...mine.bot, botId: 'robin' } }
  const { work } = sent
  for (const foreign of [
    { automations: [...work.automations, theirs] },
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
  ['at UTC', 'America/New_York', 6, 0, [10, 7, 6], [10, 7, 5], [10, 7, 11]]
] as const)(
  'runs a daily automation that day where the old computer was %s and this one is in %s, at %i:00',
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
      rrule: `FREQ=DAILY;BYHOUR=${hour};BYMINUTE=0`,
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
