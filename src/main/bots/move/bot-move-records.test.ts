import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { movedUploadIds } from '../../native-chat/agent-session-journal/forks/chat-move-paths'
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
    const all = { existingStore, store: () => store, numbers, chatRootOf: (id: string) => id }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the steps read only these
    const botItems = all as unknown as Parameters<typeof writeMovedRecords>[0]
    return { store, botItems, uploads: join(root, name, 'agent-session-attachments') }
  }
  const [old, here] = [computer('old'), computer('here')]
  onTestFinished(() => {
    old.store.dispose()
    here.store.dispose()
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
  const records = await readMovingRecords(old.botItems, scout, root, ['chat'], old.uploads)
  const file = join(root, 'records.json')
  writeFileSync(file, JSON.stringify(records))
  await writeMovedRecords(here.botItems, move, file, { chat: 'new-chat' }, here.uploads)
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
  const sent = await readMovingRecords(old.botItems, bot, root, ['chat', 'his'], old.uploads)
  writeFileSync(file, JSON.stringify(sent))
  await checkMovedRecords(here.botItems, file)
  const ids = { chat: 'new-chat', his: 'new-his' }
  const bring = () => writeMovedRecords(here.botItems, move, file, ids, here.uploads)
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
    await expect(checkMovedRecords(here.botItems, file)).rejects.toThrow('needs-update')
  }
})
