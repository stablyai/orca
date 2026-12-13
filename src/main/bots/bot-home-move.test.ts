import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import * as localRename from '../filesystem/destination-serialized-local-rename'
import * as durableStorage from '../../shared/secure-storage/secure-file-async-write'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { newBotRecord } from './bot-new-record'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import { moveBotHome } from './bot-home-move'
import { botHomeMoveJournalPath, readBotHomeMoveJournal } from './bot-home-move-journal'
import {
  botToolCredentialsPath,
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
  return {
    root,
    home,
    store,
    bot,
    quiesce: async () => ({ release: () => {}, rebaseLaunchDirectories: async () => {} }),
    changed: () => {}
  }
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

it('rebases legacy per-skill links while preserving an externally managed skills directory', async () => {
  const host = await fixture()
  const legacy = join(host.home, '.agents', 'skills')
  const externalLink = join(host.home, '.claude', 'skills')
  const external = join(testState.dir, 'external-skills')
  const source = join(host.home, 'skills', 'keeper')
  const directoryLink = process.platform === 'win32' ? 'junction' : 'dir'
  rmSync(legacy)
  mkdirSync(legacy)
  writeFileSync(join(legacy, 'owner-file'), 'keep this layout')
  symlinkSync(source, join(legacy, 'keeper'), directoryLink)
  mkdirSync(external)
  symlinkSync(source, join(external, 'keeper'), directoryLink)
  const originalTarget = readlinkSync(join(external, 'keeper'))
  rmSync(externalLink)
  symlinkSync(external, externalLink, directoryLink)

  await moveBotHome(host, { botId: host.bot.id, folder: 'after' })
  const moved = join(host.root, 'after')
  expect(realpathSync(join(moved, '.agents', 'skills', 'keeper'))).toBe(
    realpathSync(join(moved, 'skills', 'keeper'))
  )
  expect(readFileSync(join(moved, '.agents', 'skills', 'owner-file'), 'utf8')).toBe(
    'keep this layout'
  )
  expect(realpathSync(join(moved, '.claude', 'skills'))).toBe(realpathSync(external))
  expect(readlinkSync(join(external, 'keeper'))).toBe(originalTarget)
})

it('recovers an interrupted rename by explicit rollback and refuses collisions and path traversal', async () => {
  const host = await fixture()
  for (const folder of ['../escape', 'CON', 'after/name', 'new_home', 'new--home', 'new-']) {
    await expect(moveBotHome(host, { botId: host.bot.id, folder })).rejects.toThrow()
  }
  mkdirSync(join(host.root, 'taken'))
  await expect(moveBotHome(host, { botId: host.bot.id, folder: 'taken' })).rejects.toThrow(
    'already in use'
  )
  for (const folder of ['middle-1', 'third', 'before']) {
    await moveBotHome(host, { botId: host.bot.id, folder })
  }
  writeFileSync(
    botHomeMoveJournalPath(host.root),
    JSON.stringify({
      version: 1,
      botId: host.bot.id,
      workspaceId: folderWorkspaceKey(host.bot.folderWorkspaceId),
      from: 'before',
      to: 'legacy_home',
      phase: 'renamed',
      rollback: false
    })
  )
  renameSync(host.home, join(host.root, 'legacy_home'))
  await expect(moveBotHome(host, { botId: host.bot.id, folder: 'legacy_home' })).rejects.toThrow(
    'cannot be saved'
  )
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

it('releases a refused new admission with reused credentials but preserves interrupted recovery', async () => {
  const host = await fixture()
  const destination = join(host.root, 'after')
  const saved = { url: 'https://synthetic.invalid', headers: { authorization: 'SYNTHETIC_ONLY' } }
  changeBotToolCredentials(destination, new Map([['keeper', saved]]))
  const refusingHost = {
    ...host,
    quiesce: async () => {
      throw new Error('Home is active')
    }
  }
  await expect(moveBotHome(refusingHost, { botId: host.bot.id, folder: 'after' })).rejects.toThrow(
    'Home is active'
  )
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
  expect(readBotToolCredential(destination, 'keeper')).toEqual(saved)
  await moveBotHome(host, { botId: host.bot.id, folder: 'another' })
  expect(readBotToolCredential(destination, 'keeper')).toEqual(saved)

  const interrupted = {
    version: 1,
    botId: host.bot.id,
    workspaceId: folderWorkspaceKey(host.bot.folderWorkspaceId),
    from: 'another',
    to: 'final',
    phase: 'prepared',
    rollback: false
  }
  writeFileSync(botHomeMoveJournalPath(host.root), JSON.stringify(interrupted))
  await expect(moveBotHome(refusingHost, { botId: host.bot.id, folder: 'final' })).rejects.toThrow(
    'Home is active'
  )
  await expect(moveBotHome(refusingHost, { botId: host.bot.id, rollback: true })).rejects.toThrow(
    'Home is active'
  )
  expect(await readBotHomeMoveJournal(host.root)).toEqual(interrupted)
})

it.each(['retry', 'rollback'])(
  'recovers a partial chat pin write by %s without losing sealed credentials',
  async (recovery) => {
    const host = await fixture()
    const after = join(host.root, 'after')
    const chatPinsPath = join(testState.dir, 'chat-launch-directories.json')
    writeFileSync(chatPinsPath, JSON.stringify([host.home, host.home]))
    const credential = {
      url: 'https://synthetic.invalid',
      headers: { authorization: 'SYNTHETIC_ONLY' }
    }
    changeBotToolCredentials(host.home, new Map([['keeper', credential]]))
    let interrupt = true
    const registrations: string[] = []
    const migratingHost = {
      ...host,
      changed: () => {
        registrations.push(
          host.store.getFolderWorkspaces().find((row) => row.id === host.bot.folderWorkspaceId)!
            .folderPath
        )
      },
      quiesce: async (_bot: unknown, homes: readonly string[] = []) => {
        const pins: string[] = JSON.parse(readFileSync(chatPinsPath, 'utf8'))
        expect(pins.every((pin) => homes.includes(pin))).toBe(true)
        return {
          release: () => {},
          rebaseLaunchDirectories: async (to: string) => {
            for (let index = 0; index < pins.length; index += 1) {
              pins[index] = to
              writeFileSync(chatPinsPath, JSON.stringify(pins))
              if (interrupt) {
                interrupt = false
                throw new Error('Synthetic transient chat pin write failure')
              }
            }
          }
        }
      }
    }
    await expect(
      moveBotHome(migratingHost, { botId: host.bot.id, folder: 'after' })
    ).rejects.toThrow('Synthetic transient chat pin write failure')
    expect((await readBotHomeMoveJournal(host.root))?.phase).toBe('renamed')
    expect(host.store.getBots().find((row) => row.id === host.bot.id)?.folder).toBe('after')
    expect(registrations).toEqual([after])
    expect(JSON.parse(readFileSync(chatPinsPath, 'utf8'))).toEqual([after, host.home])
    expect(readBotToolCredential(after, 'keeper')).toEqual(credential)

    await closeTestStores()
    const reopened = createStore()
    await moveBotHome(
      { ...migratingHost, store: reopened, changed: () => {} },
      {
        botId: host.bot.id,
        ...(recovery === 'rollback' ? { rollback: true } : { folder: 'after' })
      }
    )
    const goal = recovery === 'rollback' ? host.home : after
    expect(await readBotHomeMoveJournal(host.root)).toBeNull()
    expect(JSON.parse(readFileSync(chatPinsPath, 'utf8'))).toEqual([goal, goal])
    expect(reopened.getBots().find((row) => row.id === host.bot.id)?.folder).toBe(
      recovery === 'rollback' ? 'before' : 'after'
    )
    expect(
      reopened.getFolderWorkspaces().find((row) => row.id === host.bot.folderWorkspaceId)
        ?.folderPath
    ).toBe(goal)
    expect(readFileSync(join(goal, 'SOUL.md'), 'utf8')).toBe(
      '# Owner instructions\nKeep this exact text.\n'
    )
    expect(readBotToolCredential(goal, 'keeper')).toEqual(credential)
  }
)

it('clears a fresh journal when unreadable tools prevent a move back to a retired home', async () => {
  const host = await fixture()
  const botId = host.bot.id
  const saved = { url: 'https://synthetic.invalid', headers: { authorization: 'SYNTHETIC_ONLY' } }
  changeBotToolCredentials(host.home, new Map([['keeper', saved]]))
  const wrongHome = readFileSync(botToolCredentialsPath(host.home))
  await moveBotHome(host, { botId, folder: 'after' })
  const marker = readFileSync(botToolCredentialsPath(host.home), 'utf8')
  const source = botToolCredentialsPath(join(host.root, 'after'))
  writeFileSync(source, wrongHome)
  await expect(moveBotHome(host, { botId, folder: 'before' })).rejects.toThrow(/cannot be unlocked/)
  expect(readFileSync(botToolCredentialsPath(host.home), 'utf8')).toBe(marker)
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
})

it.each(['retry', 'rollback'])(
  'can %s after publishing credentials when sync fails',
  async (action) => {
    const host = await fixture()
    const input = { botId: host.bot.id, folder: 'after' }
    const sync = durableStorage.bestEffortFsyncDirectory
    const fault = vi
      .spyOn(durableStorage, 'bestEffortFsyncDirectory')
      .mockImplementation(async (dir) => {
        if (dir === join(testState.dir, 'sealed-tools')) {
          throw new Error('destination sync failed')
        }
        await sync(dir)
      })
    try {
      await expect(moveBotHome(host, input)).rejects.toThrow('destination sync failed')
    } finally {
      fault.mockRestore()
    }
    expect(await readBotHomeMoveJournal(host.root)).toMatchObject({ phase: 'prepared' })
    if (action === 'rollback') {
      const after = join(host.root, 'after')
      mkdirSync(after)
      writeFileSync(join(after, 'owner'), 'unrelated')
      writeFileSync(join(after, 'bot.json'), '{invalid')
      await moveBotHome(host, { botId: host.bot.id, rollback: true })
      expect(readFileSync(join(after, 'owner'), 'utf8')).toBe('unrelated')
      expect(() => readBotToolCredential(after, 'keeper')).toThrow('This bot home moved')
    } else {
      await moveBotHome(host, input)
    }
    expect(await readBotHomeMoveJournal(host.root)).toBeNull()
  }
)

it('rolls back just the staged tool copy when an unrelated folder wins the rename race', async () => {
  const host = await fixture()
  const botId = host.bot.id
  const after = join(host.root, 'after')
  const saved = { url: 'https://synthetic.invalid', headers: { authorization: 'SYNTHETIC_ONLY' } }
  changeBotToolCredentials(host.home, new Map([['keeper', saved]]))
  const sync = durableStorage.bestEffortFsyncDirectory
  const race = vi
    .spyOn(durableStorage, 'bestEffortFsyncDirectory')
    .mockImplementation(async (dir) => {
      if (dir === join(testState.dir, 'sealed-tools')) {
        mkdirSync(after)
        writeFileSync(join(after, 'owner'), 'unrelated')
      }
      await sync(dir)
    })
  try {
    await expect(moveBotHome(host, { botId, folder: 'after' })).rejects.toThrow(/already exists/)
  } finally {
    race.mockRestore()
  }
  expect(await readBotHomeMoveJournal(host.root)).toMatchObject({ phase: 'credentials' })
  const changed = vi.fn()
  writeToolsFile(host.home, {})
  const external = JSON.stringify({
    servers: [{ name: 'local', command: join(after, 'external'), args: [] }]
  })
  writeFileSync(botToolsPath(host.home), external)
  const fault = vi
    .spyOn(durableStorage, 'bestEffortFsyncDirectory')
    .mockRejectedValueOnce(new Error('rollback sync failed'))
  try {
    await expect(moveBotHome({ ...host, changed }, { botId, rollback: true })).rejects.toThrow(
      'rollback sync failed'
    )
  } finally {
    fault.mockRestore()
  }
  await moveBotHome({ ...host, changed }, { botId, rollback: true })
  expect(readFileSync(botToolsPath(host.home), 'utf8')).toBe(external)
  expect(changed).not.toHaveBeenCalled()
  expect(readFileSync(join(after, 'owner'), 'utf8')).toBe('unrelated')
  expect(readBotToolCredential(host.home, 'keeper')).toEqual(saved)
  expect(() => readBotToolCredential(after, 'keeper')).toThrow('This bot home moved')
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
})

it('refuses oversized rebased commands before publishing a credential copy', async () => {
  const host = await fixture()
  const folder = 'x'.repeat(80)
  const command = `${host.home}/${'x'.repeat(1023 - host.home.length)}`
  mkdirSync(join(host.home, '.orca'), { recursive: true })
  writeFileSync(
    botToolsPath(host.home),
    JSON.stringify({ version: 1, servers: [{ name: 'local', command, args: [] }] })
  )
  await readBotToolsSnapshot(host.home)
  await expect(moveBotHome(host, { botId: host.bot.id, folder })).rejects.toThrow(/short(er|en)/i)
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
  expect(() => readFileSync(botToolCredentialsPath(join(host.root, folder)))).toThrow(/ENOENT/)
})

it('preserves a zero-byte destination credential file and refuses to stage a move', async () => {
  const host = await fixture()
  mkdirSync(join(testState.dir, 'sealed-tools'), { recursive: true })
  const destination = botToolCredentialsPath(join(host.root, 'after'))
  writeFileSync(destination, '')
  await expect(moveBotHome(host, { botId: host.bot.id, folder: 'after' })).rejects.toThrow()
  expect(readFileSync(destination, 'utf8')).toBe('')
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
})

it('removes only its own initial journal when publication succeeds but directory sync fails', async () => {
  const host = await fixture()
  const fault = vi
    .spyOn(durableStorage, 'bestEffortFsyncDirectory')
    .mockRejectedValueOnce(new Error('initial sync failed'))
  try {
    await expect(moveBotHome(host, { botId: host.bot.id, folder: 'after' })).rejects.toThrow(
      'initial sync failed'
    )
  } finally {
    fault.mockRestore()
  }
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
  await moveBotHome(host, { botId: host.bot.id, folder: 'alternate' })
})

it.each(['current', 'legacy'])(
  'repairs tools and skills after interrupted reverse rename with a %s journal',
  async (version) => {
    const host = await fixture()
    const after = join(host.root, 'after')
    const rollback = { botId: host.bot.id, rollback: true }
    await prepareBotToolCredentialsMove(host.home, after)
    renameSync(host.home, after)
    writeToolsFile(after, {})
    writeFileSync(
      botToolsPath(after),
      JSON.stringify({ servers: [{ name: 'local', command: join(after, 'tool'), args: [] }] })
    )
    const link = join(after, '.agents', 'skills')
    rmSync(link)
    symlinkSync(join(after, 'skills'), link, process.platform === 'win32' ? 'junction' : 'dir')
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
    const rename = localRename.renameLocalPathSerializedByDestination
    const fault = vi
      .spyOn(localRename, 'renameLocalPathSerializedByDestination')
      .mockImplementationOnce(async (from, to) => {
        await rename(from, to)
        throw new Error('interrupted reverse rename')
      })
    try {
      await expect(moveBotHome(host, rollback)).rejects.toThrow('interrupted reverse rename')
    } finally {
      fault.mockRestore()
    }
    const interrupted = await readBotHomeMoveJournal(host.root)
    expect(interrupted).toMatchObject({ phase: 'renamed', rollback: true })
    if (version === 'legacy') {
      writeFileSync(
        botHomeMoveJournalPath(host.root),
        JSON.stringify({ ...interrupted, phase: 'credentials' })
      )
    }
    await moveBotHome(host, rollback)
    expect((await readBotToolsSnapshot(host.home)).servers[0]).toMatchObject({
      command: join(host.home, 'tool')
    })
    expect(realpathSync(join(host.home, '.agents', 'skills'))).toBe(
      realpathSync(join(host.home, 'skills'))
    )
    expect(await readBotHomeMoveJournal(host.root)).toBeNull()
  }
)

it('rejects malformed tools before publishing a move or its credentials', async () => {
  const host = await fixture()
  writeToolsFile(host.home, {})
  writeFileSync(botToolsPath(host.home), '{broken')
  await expect(moveBotHome(host, { botId: host.bot.id, folder: 'after' })).rejects.toThrow(
    /repair/i
  )
  expect(await readBotHomeMoveJournal(host.root)).toBeNull()
  expect(readFileSync(botToolsPath(host.home), 'utf8')).toBe('{broken')
  expect(() => readFileSync(botToolCredentialsPath(join(host.root, 'after')))).toThrow(/ENOENT/)
})

it('isolates damaged move state to both moving homes without allowing recovery from it', async () => {
  const host = await fixture()
  const journal = botHomeMoveJournalPath(host.root)
  const other = join(host.root, 'other')
  mkdirSync(other)
  host.quiesce = async () => {
    writeFileSync(journal, '{')
    await expect(readBotHomeMoveJournal(host.root)).rejects.toThrow('repair')
    await expect(readBotToolsSnapshot(other)).resolves.toMatchObject({ servers: [] })
    for (const folder of [host.home, join(host.root, 'after')]) {
      await expect(readBotToolsSnapshot(folder)).rejects.toThrow('moving')
    }
    writeFileSync(`${journal}.scope`, '{')
    await expect(readBotToolsSnapshot(other)).rejects.toThrow('repair')
    throw new Error('admission refused')
  }
  await expect(moveBotHome(host, { botId: host.bot.id, folder: 'after' })).rejects.toThrow(
    'admission refused'
  )
})
