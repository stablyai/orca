import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { newBotRecord } from './bot-new-record'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import { moveBotHome } from './bot-home-move'
import { botHomeMoveJournalPath, readBotHomeMoveJournal } from './bot-home-move-journal'
import {
  changeBotToolCredentials,
  prepareBotToolCredentialsMove,
  readBotToolCredential,
  useBotToolCredentialsRoot
} from './bot-tool-credentials'
import {
  call,
  closeUpstreams,
  installFakeSealingStore,
  upstream,
  writeToolsFile
} from './tool-relay/bot-tool-relay.test-fixtures'
import { botToolCredentialSource } from './tool-oauth/bot-tool-credential-source'
import { linkBotOwnSkills } from './bot-own-skills'
import { botToolsPath } from './bot-tools-path'
import { changeBotToolServers, readBotToolsSnapshot } from './bot-tools-file'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-home-move-'))
  useBotToolCredentialsRoot(join(testState.dir, 'sealed-tools'))
  installFakeSealingStore()
})
afterEach(async () => {
  closeUpstreams()
  await closeTestStores()
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function fixture() {
  const store = createStore()
  const physicalRoot = join(testState.dir, 'bot-storage')
  mkdirSync(physicalRoot)
  const root = join(testState.dir, 'bots')
  symlinkSync(physicalRoot, root, process.platform === 'win32' ? 'junction' : 'dir')
  const home = join(root, 'before')
  const group = store.createProjectGroup({ name: 'Bots', parentPath: root, createdFrom: 'manual' })
  const workspace = store.createFolderWorkspace({
    projectGroupId: group.id,
    name: 'Synthetic keeper',
    folderPath: home
  })
  const bot = {
    ...newBotRecord({ name: 'Synthetic keeper' }, 1),
    paused: true,
    folder: 'before',
    folderWorkspaceId: workspace.id,
    chatSessionId: 'history-reference'
  }
  await writeBotHome(
    localBotHomeFilesystem,
    home,
    bot,
    '# Owner instructions\nKeep this exact text.\n'
  )
  mkdirSync(join(home, 'skills', 'keeper'), { recursive: true })
  writeFileSync(
    join(home, 'skills', 'keeper', 'SKILL.md'),
    '---\nname: keeper\ndescription: Keep the synthetic fixture.\n---\n# Keeper\n'
  )
  await linkBotOwnSkills(home)
  store.saveBot(bot)
  await store.flushPendingOrThrowAsync()
  return { root, home, store, bot, quiesce: async () => () => {}, changed: () => {} }
}

it('keeps identity, instructions and usable sealed tools through move, store reopen and move back', async () => {
  const fixtureHome = await fixture()
  const { bot, root, home } = fixtureHome
  const server = await upstream((seen, res) => {
    res.writeHead(seen.headers.authorization === 'Bearer SYNTHETIC_ONLY' ? 200 : 401)
    res.end('synthetic-tool-ok')
  })
  writeToolsFile(home, { 'synthetic-cred': server.url })
  const config = JSON.parse(readFileSync(botToolsPath(home), 'utf8'))
  config.servers.push({ name: 'local', command: join(home, 'tool'), args: [join(home, 'data')] })
  writeFileSync(botToolsPath(home), `${JSON.stringify(config, null, 2)}\n`)
  changeBotToolCredentials(
    home,
    new Map([
      ['synthetic-cred', { url: server.url, headers: { authorization: 'Bearer SYNTHETIC_ONLY' } }]
    ])
  )
  const oldEditorVersion = (await readBotToolsSnapshot(home)).version
  await moveBotHome(fixtureHome, { botId: bot.id, folder: 'after' })
  await closeTestStores()
  const reopened = createStore()
  const stored = reopened.getBots().find((row) => row.id === bot.id)
  expect(stored).toEqual({ ...bot, folder: 'after', updatedAt: expect.any(Number) })
  expect(
    reopened.getFolderWorkspaces().find((row) => row.id === bot.folderWorkspaceId)?.folderPath
  ).toBe(join(root, 'after'))
  expect(readFileSync(join(root, 'after', 'SOUL.md'), 'utf8')).toBe(
    '# Owner instructions\nKeep this exact text.\n'
  )
  expect(realpathSync(join(root, 'after', '.agents', 'skills', 'keeper'))).toBe(
    realpathSync(join(root, 'after', 'skills', 'keeper'))
  )
  expect(JSON.parse(readFileSync(botToolsPath(join(root, 'after')), 'utf8')).servers[1]).toEqual({
    name: 'local',
    command: join(root, 'after', 'tool'),
    args: [join(root, 'after', 'data')]
  })
  const credential = await botToolCredentialSource()({
    host: 'local',
    folder: join(root, 'after'),
    credentialId: 'synthetic-cred',
    signal: new AbortController().signal
  })
  expect(credential.kind).toBe('ready')
  const saved = readBotToolCredential(join(root, 'after'), 'synthetic-cred')
  expect(saved).not.toBeNull()
  expect((await call(saved!.url, { headers: saved!.headers })).status).toBe(200)
  await moveBotHome({ ...fixtureHome, store: reopened }, { botId: bot.id, folder: 'third' })
  const interrupted = {
    version: 1,
    botId: bot.id,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    from: 'third',
    to: 'before',
    phase: 'prepared',
    rollback: false
  }
  writeFileSync(botHomeMoveJournalPath(root), JSON.stringify(interrupted))
  await moveBotHome({ ...fixtureHome, store: reopened }, { botId: bot.id, rollback: true })
  expect(await readBotHomeMoveJournal(root)).toBeNull()
  expect(reopened.getBots().find((row) => row.id === bot.id)?.folder).toBe('third')

  writeFileSync(botHomeMoveJournalPath(root), JSON.stringify(interrupted))
  await prepareBotToolCredentialsMove(join(root, 'third'), home, true)
  writeFileSync(
    botHomeMoveJournalPath(root),
    JSON.stringify({ ...interrupted, phase: 'credentials' })
  )
  await closeTestStores()
  const recovering = createStore()
  await moveBotHome({ ...fixtureHome, store: recovering }, { botId: bot.id, rollback: true })
  expect(await readBotHomeMoveJournal(root)).toBeNull()
  expect(readBotToolCredential(join(root, 'third'), 'synthetic-cred')?.headers.authorization).toBe(
    'Bearer SYNTHETIC_ONLY'
  )
  expect(() => readBotToolCredential(home, 'synthetic-cred')).toThrow('This bot home moved')

  await moveBotHome({ ...fixtureHome, store: recovering }, { botId: bot.id, folder: 'before' })
  expect(readBotToolCredential(home, 'synthetic-cred')?.headers.authorization).toBe(
    'Bearer SYNTHETIC_ONLY'
  )
  expect(readFileSync(join(home, 'SOUL.md'), 'utf8')).toBe(
    '# Owner instructions\nKeep this exact text.\n'
  )
  const returned = readBotToolCredential(home, 'synthetic-cred')
  expect((await call(returned!.url, { headers: returned!.headers })).status).toBe(200)
  changeBotToolCredentials(home, new Map([['synthetic-cred', returned!]]))
  await expect(changeBotToolServers(home, (entries) => entries, oldEditorVersion)).rejects.toThrow(
    'Tools changed'
  )
  writeFileSync(
    botHomeMoveJournalPath(root),
    JSON.stringify({ ...interrupted, phase: 'committed', rollback: true })
  )
  await prepareBotToolCredentialsMove(home, join(root, 'third'), true)
  await closeTestStores()
  const reverseRecovery = createStore()
  await moveBotHome({ ...fixtureHome, store: reverseRecovery }, { botId: bot.id, rollback: true })
  expect(await readBotHomeMoveJournal(root)).toBeNull()
  expect(reverseRecovery.getBots().find((row) => row.id === bot.id)?.folder).toBe('third')
  const restored = readBotToolCredential(join(root, 'third'), 'synthetic-cred')
  expect((await call(restored!.url, { headers: restored!.headers })).status).toBe(200)
})

it('recovers an interrupted rename by explicit rollback and refuses collisions and path traversal', async () => {
  const host = await fixture()
  for (const folder of ['../escape', 'CON', 'after/name']) {
    await expect(moveBotHome(host, { botId: host.bot.id, folder })).rejects.toThrow()
  }
  mkdirSync(join(host.root, 'taken'))
  await expect(moveBotHome(host, { botId: host.bot.id, folder: 'taken' })).rejects.toThrow(
    'already in use'
  )
  for (const folder of ['middle', 'third', 'before']) {
    await moveBotHome(host, { botId: host.bot.id, folder })
  }
  writeFileSync(
    botHomeMoveJournalPath(host.root),
    JSON.stringify({
      version: 1,
      botId: host.bot.id,
      workspaceId: folderWorkspaceKey(host.bot.folderWorkspaceId),
      from: 'before',
      to: 'after',
      phase: 'renamed',
      rollback: false
    })
  )
  renameSync(host.home, join(host.root, 'after'))
  await closeTestStores()
  const reopened = createStore()
  await moveBotHome({ ...host, store: reopened }, { botId: host.bot.id, rollback: true })
  expect(reopened.getBots().find((row) => row.id === host.bot.id)?.folder).toBe('before')
  expect(readFileSync(join(host.home, 'SOUL.md'), 'utf8')).toBe(
    '# Owner instructions\nKeep this exact text.\n'
  )
})

it('rejects a linked tools directory before starting a move', async () => {
  const host = await fixture()
  const toolsDirectory = join(host.home, '.orca')
  const separate = join(testState.dir, 'user-managed-tools')
  mkdirSync(separate)
  rmSync(toolsDirectory, { recursive: true, force: true })
  symlinkSync(separate, toolsDirectory, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(moveBotHome(host, { botId: host.bot.id, folder: 'after' })).rejects.toThrow(
    'local tools file'
  )
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
  expect(host.store.getBots().find((row) => row.id === host.bot.id)?.folder).toBe('before')
})
