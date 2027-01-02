import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { movedUploadIds } from '../../native-chat/agent-session-journal/forks/chat-move-paths'
import { BotItemsStore } from '../items/bot-items-store'
import { openMovedCards, readMovingRecords, writeMovedRecords } from './bot-move-records'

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

// Else a picture in a comment points at a folder of the computer the bot left.
it('leads the pictures in item comments to where they lie here', async () => {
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
  const records = await readMovingRecords(old.botItems, 'scout', root, ['chat'], old.uploads)
  const file = join(root, 'records.json')
  writeFileSync(file, JSON.stringify(records))
  const move = {
    moveId: 'move',
    botId: 'scout',
    installationId: 'old',
    targetInstallationId: 'here'
  }
  await writeMovedRecords(here.botItems, move, file, { chat: 'new-chat' }, here.uploads)
  const comment = here.store.events(uid, 0, 50).find(({ kind }) => kind === 'commented')!
  const there = join(here.uploads, movedUploadIds('move', [upload]).get(upload)!, 'a b.png')
  expect(comment.data).toMatchObject({ text: `See "${there}"`, images: [{ path: there }] })
  expect(records.uploads.names).toEqual({ [upload]: ['a b.png', 'a'] })
})
