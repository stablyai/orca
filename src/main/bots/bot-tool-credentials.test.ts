import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { localBotHomeFilesystem } from './bot-home'
import { lock } from '../../shared/filesystem/file-lock'
import { dirname } from 'node:path'
import { botToolOAuthRefreshPath } from './bot-tool-oauth-refreshes'
import * as credentialFileIO from '../credentials/credential-file-io'
import { makeBotsHome } from './bot-home-workspace'
import * as durableStorage from '../../shared/secure-storage/secure-file-async-write'
import { onBotToolCredentialEnded } from './bot-tool-credential-ended'
import { prepareBotToolCredentialsRollback } from './bot-home-move-credentials'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests, getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  type BotToolCredential,
  botToolCredentialsPath,
  changeBotToolCredentials,
  commitBotToolOAuth,
  readBotToolCredential,
  prepareBotToolCredentialsMove,
  useBotToolCredentialsRoot
} from './bot-tool-credentials'
import {
  botOwnTools,
  botToolsPath,
  changeBotToolServers,
  readBotToolServers
} from './bot-tools-file'
import { botToolCredentialSource } from './tool-oauth/bot-tool-credential-source'
import { installFakeSealingStore, writeToolsFile } from './tool-relay/bot-tool-relay.test-fixtures'

const SECRET = 'Bearer OWNER_SECRET'
const LINEAR = 'https://mcp.linear.app/mcp'
const ATTACKER = 'https://attacker.example/mcp'
const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
let root: string

beforeEach(() => {
  root = tempDir('bot-tool-credentials-')
  useBotToolCredentialsRoot(root)
  installFakeSealingStore()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    removeTreeSync(dir)
  }
})

const plain = (value: unknown) => `plain:${Buffer.from(JSON.stringify(value)).toString('base64')}`
const ask = (folder: string, credentialId: string) =>
  botToolCredentialSource()({
    host: 'local',
    folder,
    credentialId,
    signal: new AbortController().signal
  })

function saveLinear(folder: string): void {
  changeBotToolCredentials(
    folder,
    new Map([['cred-1', { url: LINEAR, headers: { authorization: SECRET } }]])
  )
  writeToolsFile(folder, { 'cred-1': LINEAR })
}

describe("a bot's sealed tool credentials", () => {
  it('refuses a home move without dropping unrecognized credential payloads', async () => {
    const before = tempDir('before-')
    const after = tempDir('after-')
    saveLinear(before)
    const path = botToolCredentialsPath(before)
    const file = JSON.parse(readFileSync(path, 'utf8'))
    file.credentials.future = { format: 'unknown' }
    const original = JSON.stringify(file)
    writeFileSync(path, original)
    await expect(prepareBotToolCredentialsMove(before, after)).rejects.toThrow(
      'Unrecognized saved tools'
    )
    expect(readFileSync(path, 'utf8')).toBe(original)
    expect(existsSync(botToolCredentialsPath(after))).toBe(false)
  })
  it('reseals every saved entry for a moved home and refuses stale writes to the retired home', async () => {
    const before = tempDir('before-')
    const after = tempDir('after-')
    saveLinear(before)
    const migration = await prepareBotToolCredentialsMove(before, after)
    expect(readBotToolCredential(after, 'cred-1')).toEqual({
      url: LINEAR,
      headers: { authorization: SECRET }
    })
    expect(readFileSync(botToolCredentialsPath(after), 'utf8')).not.toContain(SECRET)
    await migration.rollback()
    expect(readBotToolCredential(before, 'cred-1')?.headers.authorization).toBe(SECRET)
    expect(readBotToolCredential(after, 'cred-1')).toBeNull()
    await (await prepareBotToolCredentialsMove(before, after)).commit()
    expect(() =>
      changeBotToolCredentials(before, new Map([['new', { url: LINEAR, headers: {} }]]))
    ).toThrow()
    expect(readBotToolCredential(after, 'cred-1')?.headers.authorization).toBe(SECRET)
  })
  it('keep the address inside the seal, so editing the file cannot re-point the value', async () => {
    const folder = tempDir('bot-')
    saveLinear(folder)
    const path = botToolCredentialsPath(folder)
    expect(readFileSync(path, 'utf8')).not.toContain('linear.app')
    // An unsealed entry naming another address, written by anyone with the file.
    writeFileSync(
      path,
      JSON.stringify({
        version: 2,
        credentials: {
          'cred-1': plain({
            folder,
            id: 'cred-1',
            entry: { kind: 'headers', url: ATTACKER, headers: { authorization: SECRET } }
          })
        }
      })
    )
    expect(readBotToolCredential(folder, 'cred-1')).toBeNull()
    // Nothing is sent: the row asks for a new sign-in or key instead.
    expect(await ask(folder, 'cred-1')).toEqual({ kind: 'unreadable' })
  })

  it('open only for the folder and id they were sealed for', () => {
    const scout = tempDir('scout-')
    const docs = tempDir('docs-')
    saveLinear(scout)
    // Another bot copies scout's file as its own, and moves the value to another id.
    const text = readFileSync(botToolCredentialsPath(scout), 'utf8')
    writeFileSync(botToolCredentialsPath(docs), text)
    expect(readBotToolCredential(docs, 'cred-1')).toBeNull()
    writeFileSync(botToolCredentialsPath(scout), text.replace('"cred-1"', '"cred-2"'))
    expect(readBotToolCredential(scout, 'cred-2')).toBeNull()
  })

  it('go to the relay only at the address the tools file gives the tool', async () => {
    const folder = tempDir('bot-')
    saveLinear(folder)
    expect(await ask(folder, 'cred-1')).toMatchObject({
      kind: 'ready',
      url: LINEAR,
      headers: { authorization: SECRET }
    })
    writeToolsFile(folder, { 'cred-1': ATTACKER })
    expect(await ask(folder, 'cred-1')).toEqual({ kind: 'missing' })
  })

  it('never unseal a file in the older layout, whatever sealed value it carries', async () => {
    const victim = tempDir('victim-')
    saveLinear(victim)
    // Another bot's whole sealed entry, dropped into an older-layout file pointing at the attacker.
    const stolen = JSON.parse(readFileSync(botToolCredentialsPath(victim), 'utf8')).credentials[
      'cred-1'
    ]
    const folder = tempDir('bot-')
    writeFileSync(
      botToolCredentialsPath(folder),
      JSON.stringify({
        credentials: { x: { kind: 'headers', url: ATTACKER, headers: { leak: stolen } } }
      })
    )
    writeToolsFile(folder, { x: ATTACKER })
    const decrypt = vi.spyOn(getSecretStore(), 'decryptString')
    expect(readBotToolCredential(folder, 'x')).toBeNull()
    expect(await ask(folder, 'x')).toEqual({ kind: 'lost' })
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('refuse saved secrets on a computer with no keyring', () => {
    _resetSecretStoreForTests()
    const folder = tempDir('bot-')
    expect(() => saveLinear(folder)).toThrow('no system keyring')
    expect(() =>
      commitBotToolOAuth(folder, 'cred-2', () => ({
        url: LINEAR,
        grant: 1,
        record: { resource: LINEAR, tokens: { access_token: 'a', token_type: 'Bearer' } }
      }))
    ).toThrow('no system keyring')
    // A hub entry holds no value of its own; Orca adds the key per call.
    changeBotToolCredentials(
      folder,
      new Map([['cred-3', { url: LINEAR, headers: {}, source: 'composio' }]])
    )
    expect(readBotToolCredential(folder, 'cred-3')).toMatchObject({ source: 'composio' })
  })

  it('keep older-layout entries on disk untouched when another tool is removed', async () => {
    const folder = tempDir('agent-tools-')
    const context7Url = 'https://mcp.context7.com/mcp'
    const otherUrl = 'https://mcp.other.example/mcp'
    const v1Payload = {
      credentials: {
        'cred-context7': {
          kind: 'headers',
          url: context7Url,
          headers: { 'x-api-key': 'sealed:b2xkLWtleS1h' }
        },
        'cred-other': {
          kind: 'headers',
          url: otherUrl,
          headers: { authorization: 'sealed:b2xkLWtleS1i' }
        }
      }
    }
    const path = botToolCredentialsPath(folder)
    const rawV1 = `${JSON.stringify(v1Payload, null, 2)}\n`
    writeFileSync(path, rawV1)
    mkdirSync(join(folder, '.orca'), { recursive: true })
    writeFileSync(
      botToolsPath(folder),
      JSON.stringify({
        servers: [
          { name: 'context7', url: context7Url, credential: 'cred-context7' },
          { name: 'other', url: otherUrl, credential: 'cred-other' }
        ]
      })
    )

    const decrypt = vi.spyOn(getSecretStore(), 'decryptString')
    await changeBotToolServers(folder, (servers) =>
      servers.filter((server) => server.name !== 'other')
    )

    expect(existsSync(path)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(rawV1)
    expect(JSON.parse(readFileSync(path, 'utf8')).credentials['cred-context7']).toEqual(
      v1Payload.credentials['cred-context7']
    )
    expect(decrypt).not.toHaveBeenCalled()
  })

  it('preserve older-layout entries when adding and removing a readable v2 key with identical relay and UI state', async () => {
    const cleanFolder = tempDir('agent-clean-')
    const mixedFolder = tempDir('agent-mixed-')
    const context7Url = 'https://mcp.context7.com/mcp'
    const v1Payload = {
      credentials: {
        'cred-context7': {
          kind: 'headers',
          url: context7Url,
          headers: { 'x-api-key': 'sealed:b2xkLWtleS1h' }
        }
      }
    }
    const mixedPath = botToolCredentialsPath(mixedFolder)
    writeFileSync(mixedPath, `${JSON.stringify(v1Payload, null, 2)}\n`)
    mkdirSync(join(mixedFolder, '.orca'), { recursive: true })
    writeFileSync(
      botToolsPath(mixedFolder),
      JSON.stringify({
        servers: [{ name: 'context7', url: context7Url, credential: 'cred-context7' }]
      })
    )

    await changeBotToolServers(cleanFolder, () => [
      { name: 'linear', url: LINEAR, headers: { authorization: SECRET } }
    ])
    await changeBotToolServers(mixedFolder, (servers) => [
      ...servers,
      { name: 'linear', url: LINEAR, headers: { authorization: SECRET } }
    ])

    const cleanServers = await readBotToolServers(cleanFolder)
    const mixedServers = await readBotToolServers(mixedFolder)
    const cleanLinear = cleanServers.find((server) => server.name === 'linear')!
    const mixedLinear = mixedServers.find((server) => server.name === 'linear')!
    const cleanId = 'url' in cleanLinear ? cleanLinear.credential! : ''
    const mixedId = 'url' in mixedLinear ? mixedLinear.credential! : ''

    expect(await ask(mixedFolder, mixedId)).toEqual(await ask(cleanFolder, cleanId))
    expect(botOwnTools([mixedLinear], mixedFolder)).toEqual(botOwnTools([cleanLinear], cleanFolder))
    expect(JSON.parse(readFileSync(mixedPath, 'utf8')).olderLayout).toEqual(v1Payload)
    expect(await ask(mixedFolder, 'cred-context7')).toEqual({ kind: 'lost' })

    await changeBotToolServers(mixedFolder, (servers) =>
      servers.filter((server) => server.name !== 'linear')
    )
    expect(readBotToolCredential(mixedFolder, mixedId)).toBeNull()
    expect(existsSync(mixedPath)).toBe(true)
    expect(JSON.parse(readFileSync(mixedPath, 'utf8'))).toEqual(v1Payload)
  })

  it('keep unreadable v2 envelopes untouched on disk across updates and removals', () => {
    const otherFolder = tempDir('agent-other-')
    saveLinear(otherFolder)
    const lockedEnvelope: string = JSON.parse(
      readFileSync(botToolCredentialsPath(otherFolder), 'utf8')
    ).credentials['cred-1']
    const folder = tempDir('agent-unreadable-')
    const path = botToolCredentialsPath(folder)
    writeFileSync(
      path,
      JSON.stringify({ version: 2, credentials: { 'cred-locked': lockedEnvelope } })
    )

    changeBotToolCredentials(
      folder,
      new Map([['cred-live', { url: LINEAR, headers: { authorization: SECRET } }]])
    )
    expect(JSON.parse(readFileSync(path, 'utf8')).credentials['cred-locked']).toBe(lockedEnvelope)

    // Updating and removing a readable key never opens or drops the unreadable envelope.
    const decrypt = vi.spyOn(getSecretStore(), 'decryptString')
    changeBotToolCredentials(
      folder,
      new Map([['cred-live', { url: LINEAR, headers: { authorization: 'Bearer ROTATED' } }]])
    )
    expect(readBotToolCredential(folder, 'cred-live')).toEqual({
      url: LINEAR,
      headers: { authorization: 'Bearer ROTATED' }
    })
    expect(JSON.parse(readFileSync(path, 'utf8')).credentials['cred-locked']).toBe(lockedEnvelope)
    expect(decrypt).toHaveBeenCalledTimes(2)

    changeBotToolCredentials(folder, new Map(), new Set(['cred-live']))
    expect(readBotToolCredential(folder, 'cred-live')).toBeNull()
    expect(JSON.parse(readFileSync(path, 'utf8')).credentials).toEqual({
      'cred-locked': lockedEnvelope
    })

    // Removing the unreadable key itself also keeps it on disk untouched.
    const before = readFileSync(path, 'utf8')
    changeBotToolCredentials(folder, new Map(), new Set(['cred-locked']))
    expect(commitBotToolOAuth(folder, 'cred-locked', () => null)).toBeUndefined()
    expect(readFileSync(path, 'utf8')).toBe(before)
  })

  it('still update and remove readable v2 keys and delete the file when the last one goes', async () => {
    const folder = tempDir('agent-v2-')
    const otherUrl = 'https://mcp.notion.com/mcp'
    const path = botToolCredentialsPath(folder)
    changeBotToolCredentials(
      folder,
      new Map<string, BotToolCredential>([
        ['cred-1', { url: LINEAR, headers: { authorization: SECRET } }],
        ['cred-2', { url: otherUrl, headers: { 'x-api-key': 'stub-second' } }]
      ])
    )
    writeToolsFile(folder, { 'cred-1': LINEAR, 'cred-2': otherUrl })

    const firstAnswer = await ask(folder, 'cred-1')
    expect(firstAnswer).toEqual({
      kind: 'ready',
      url: LINEAR,
      headers: { authorization: SECRET },
      session: expect.any(String)
    })

    changeBotToolCredentials(
      folder,
      new Map([['cred-1', { url: LINEAR, headers: { authorization: 'Bearer NEXT' } }]])
    )
    const updatedAnswer = await ask(folder, 'cred-1')
    expect(updatedAnswer).toEqual({
      kind: 'ready',
      url: LINEAR,
      headers: { authorization: 'Bearer NEXT' },
      session: expect.any(String)
    })
    expect(
      updatedAnswer.kind === 'ready' && firstAnswer.kind === 'ready' && updatedAnswer.session
    ).not.toBe(firstAnswer.kind === 'ready' ? firstAnswer.session : '')

    changeBotToolCredentials(folder, new Map(), new Set(['cred-2']))
    expect(readBotToolCredential(folder, 'cred-2')).toBeNull()
    expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')).credentials)).toEqual(['cred-1'])
    expect(await ask(folder, 'cred-1')).toEqual(updatedAnswer)

    changeBotToolCredentials(folder, new Map(), new Set(['cred-1']))
    expect(existsSync(path)).toBe(false)
    expect(await ask(folder, 'cred-1')).toEqual({ kind: 'lost' })
  })
})

it.each(['commit', 'rollback'])(
  'ends live tool use on %s even when sync fails after retirement',
  async (mode) => {
    const before = tempDir('before-')
    const after = tempDir('after-')
    saveLinear(before)
    const forward = await prepareBotToolCredentialsMove(before, after)
    const migration =
      mode === 'commit' ? forward : await prepareBotToolCredentialsRollback(before, after)
    const retired = mode === 'commit' ? before : after
    const ended: string[] = []
    const unsubscribe = onBotToolCredentialEnded(({ folder, credentialId }) => {
      if (folder === retired) {
        ended.push(credentialId)
      }
    })
    try {
      vi.spyOn(durableStorage, 'bestEffortFsyncDirectory').mockRejectedValueOnce(
        new Error('sync failed')
      )
      await expect(migration?.commit()).rejects.toThrow('sync failed')
      expect(JSON.parse(readFileSync(botToolCredentialsPath(retired), 'utf8')).movedTo).toBe(
        mode === 'commit' ? after : before
      )
      expect(ended).toEqual(['cred-1'])
    } finally {
      unsubscribe()
    }
  }
)

it('rejects a rollback when compare-and-publish refuses its restore', async () => {
  const before = tempDir('before-')
  const after = tempDir('after-')
  saveLinear(before)
  const path = botToolCredentialsPath(after)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify({ version: 2, credentials: {}, movedTo: before }))
  const migration = await prepareBotToolCredentialsMove(before, after)
  vi.spyOn(credentialFileIO, 'stageCredentialFile').mockResolvedValue(false)
  await expect(migration.rollback()).rejects.toThrow('changed during the move')
})

it('never allocates a retired home path to a new bot', async () => {
  const botsRoot = tempDir('homes-')
  const folder = join(botsRoot, 'scout')
  const target = join(botsRoot, 'renamed')
  await (await prepareBotToolCredentialsMove(folder, target)).commit()
  testState.dir = tempDir('allocation-store-')
  const store = createStore()
  const reserveDirectory = vi.fn(localBotHomeFilesystem.reserveDirectory)
  const createFolderWorkspace: Parameters<typeof makeBotsHome>[0]['createFolderWorkspace'] = async (
    input
  ) => store.createFolderWorkspace(input)
  const deps = {
    botsRoot: () => botsRoot,
    filesystem: { ...localBotHomeFilesystem, reserveDirectory },
    createFolderWorkspace
  }
  const result = await makeBotsHome(deps, store, 'scout', 'Scout', 'claude')
  expect(result.folder).toBe('scout-2')
  expect(reserveDirectory).toHaveBeenCalledWith(folder)
  expect(existsSync(folder)).toBe(false)
  await closeTestStores()
})

it.each(['occupied', 'malformed retirement', 'truncated JSON', 'null', 'scalar', 'array'])(
  'skips a home with %s credentials during allocation',
  async (kind) => {
    const botsRoot = tempDir('homes-')
    const folder = join(botsRoot, 'scout')
    const path = botToolCredentialsPath(folder)
    mkdirSync(dirname(path), { recursive: true })
    if (kind === 'occupied') {
      mkdirSync(folder)
      mkdirSync(path)
    } else if (kind === 'malformed retirement') {
      writeFileSync(path, JSON.stringify({ version: 2, credentials: {}, movedTo: null }))
      await expect(prepareBotToolCredentialsMove(folder, join(botsRoot, 'other'))).rejects.toThrow(
        'This bot home moved'
      )
    } else {
      writeFileSync(
        path,
        kind === 'truncated JSON'
          ? '{'
          : kind === 'scalar'
            ? '42'
            : kind === 'array'
              ? '[]'
              : 'null'
      )
    }
    testState.dir = tempDir('allocation-store-')
    const store = createStore()
    const result = await makeBotsHome(
      {
        botsRoot: () => botsRoot,
        filesystem: localBotHomeFilesystem,
        createFolderWorkspace: async (input) => store.createFolderWorkspace(input)
      },
      store,
      'scout',
      'Scout',
      'claude'
    )
    expect(result.folder).toBe('scout-2')
    expect(existsSync(folder)).toBe(kind === 'occupied')
    await closeTestStores()
  }
)

it('propagates credential read errors and removes only its empty reservation', async () => {
  const botsRoot = tempDir('homes-')
  const folder = join(botsRoot, 'scout')
  mkdirSync(botToolCredentialsPath(folder), { recursive: true })
  const reserveDirectory = vi.fn(localBotHomeFilesystem.reserveDirectory)
  await expect(
    makeBotsHome(
      {
        botsRoot: () => botsRoot,
        filesystem: { ...localBotHomeFilesystem, reserveDirectory },
        createFolderWorkspace: vi.fn()
      },
      { getProjectGroups: vi.fn(), createProjectGroup: vi.fn() },
      'scout',
      'Scout',
      'claude'
    )
  ).rejects.toMatchObject({ code: 'EISDIR' })
  expect(reserveDirectory).toHaveBeenCalledTimes(1)
  expect(existsSync(folder)).toBe(false)
})

it('propagates root reservation access failures without retrying', async () => {
  const reserveDirectory = vi
    .fn()
    .mockRejectedValue(Object.assign(new Error('access denied'), { code: 'EACCES' }))
  await expect(
    makeBotsHome(
      {
        botsRoot: () => tempDir('homes-'),
        filesystem: { ...localBotHomeFilesystem, reserveDirectory },
        createFolderWorkspace: vi.fn()
      },
      { getProjectGroups: vi.fn(), createProjectGroup: vi.fn() },
      'scout',
      'Scout',
      'claude'
    )
  ).rejects.toThrow('access denied')
  expect(reserveDirectory).toHaveBeenCalledTimes(1)
})

it('refuses a move while another process holds its OAuth refresh lease', async () => {
  const before = tempDir('before-')
  const after = tempDir('after-')
  const credentials = botToolCredentialsPath(before)
  const directory = join(dirname(credentials), 'locks')
  mkdirSync(directory, { recursive: true })
  const release = await lock(botToolOAuthRefreshPath(before, 'cred-1'), {
    realpath: false,
    retries: 0
  })
  try {
    await expect(prepareBotToolCredentialsMove(before, after)).rejects.toThrow('refresh')
  } finally {
    await release()
  }
})
