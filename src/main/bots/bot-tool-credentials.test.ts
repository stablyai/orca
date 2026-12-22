import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests, getSecretStore } from '../../shared/secure-storage/secret-store'
import { sealEntry } from './bot-tool-credential-envelope'
import {
  type BotToolCredential,
  botToolCredentialMetadata,
  botToolCredentialsPath,
  changeBotToolCredentials,
  commitBotToolOAuth,
  readBotToolCredential,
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
  it('rotate the revision only when the stored header or source configuration changes', () => {
    const folder = tempDir('bot-')
    const save = (credential: BotToolCredential) => {
      changeBotToolCredentials(folder, new Map([['cred-1', credential]]))
      const metadata = botToolCredentialMetadata(folder, 'cred-1')
      expect(metadata.credentialRevision).toMatch(/.+/)
      expect(JSON.stringify(metadata)).not.toContain(SECRET)
      expect(JSON.stringify(metadata)).not.toContain('private-hub')
      return metadata.credentialRevision
    }
    const first = { url: LINEAR, headers: { authorization: SECRET, accept: 'json' } }
    const revision = save(first)
    expect(botToolCredentialMetadata(folder, 'cred-1')).toEqual({
      headerNames: ['authorization', 'accept'],
      credentialKind: 'headers',
      credentialRevision: revision
    })
    expect(save({ url: LINEAR, headers: { accept: 'json', authorization: SECRET } })).toBe(revision)
    const changed = save({ url: LINEAR, headers: { authorization: SECRET, accept: 'text' } })
    expect(changed).not.toBe(revision)
    const renamed = save({ url: LINEAR, headers: { authorization: SECRET, format: 'text' } })
    expect(renamed).not.toBe(changed)
    const moved = { url: ATTACKER, headers: { authorization: SECRET, format: 'text' } }
    const movedRevision = save(moved)
    expect(movedRevision).not.toBe(renamed)
    const sourced = { ...moved, source: 'private-hub' }
    const sourceRevision = save(sourced)
    expect(sourceRevision).not.toBe(movedRevision)
    expect(botToolCredentialMetadata(folder, 'cred-1')).toEqual({
      headerNames: ['authorization', 'format'],
      credentialKind: 'source',
      credentialRevision: sourceRevision
    })
    expect(save({ ...sourced, headers: { format: 'text', authorization: SECRET } })).toBe(
      sourceRevision
    )
    expect(save({ ...sourced, source: 'other-hub' })).not.toBe(sourceRevision)
  })

  it.each(['headers', 'source'] as const)(
    'assigns a legacy v2 %s revision only on write',
    (kind) => {
      const folder = tempDir('bot-')
      const values = { url: LINEAR, headers: { authorization: SECRET } }
      const entry = kind === 'source' ? { kind, ...values, source: 'hub' } : { kind, ...values }
      const { envelope } = sealEntry(folder, 'cred-1', entry)
      const path = botToolCredentialsPath(folder)
      const text = JSON.stringify({ version: 2, credentials: { 'cred-1': envelope } })
      writeFileSync(path, text)
      expect(botToolCredentialMetadata(folder, 'cred-1')).toEqual({
        headerNames: ['authorization'],
        credentialKind: kind,
        credentialRevision: null
      })
      expect(readFileSync(path, 'utf8')).toBe(text)
      changeBotToolCredentials(folder, new Map([['cred-1', entry]]))
      expect(botToolCredentialMetadata(folder, 'cred-1').credentialRevision).toMatch(/.+/)
    }
  )

  it('distinguishes a signed-out OAuth entry from absent or unreadable credentials', () => {
    const folder = tempDir('bot-')
    const absent = { headerNames: [], credentialKind: null, credentialRevision: null }
    expect(botToolCredentialMetadata(folder, 'cred-1')).toEqual(absent)
    commitBotToolOAuth(folder, 'cred-1', () => ({
      url: LINEAR,
      grant: 0,
      record: { resource: LINEAR }
    }))
    expect(botToolCredentialMetadata(folder, 'cred-1')).toEqual({
      headerNames: [],
      credentialKind: 'oauth',
      credentialRevision: 'oauth:1'
    })
    expect(botToolCredentialMetadata(folder, undefined)).toEqual(absent)
    expect(botToolCredentialMetadata(folder, 'missing')).toEqual(absent)
    _resetSecretStoreForTests()
    expect(botToolCredentialMetadata(folder, 'cred-1')).toEqual(absent)
    installFakeSealingStore()
    const path = botToolCredentialsPath(folder)
    writeFileSync(
      path,
      JSON.stringify({ version: 2, credentials: { bad: 'sealed:AAAA', invalid: SECRET } })
    )
    expect(botToolCredentialMetadata(folder, 'bad')).toEqual(absent)
    expect(botToolCredentialMetadata(folder, 'invalid')).toEqual(absent)
    changeBotToolCredentials(folder, new Map([['bad', { url: LINEAR, headers: { key: SECRET } }]]))
    expect(botToolCredentialMetadata(folder, 'bad').credentialRevision).toMatch(/.+/)
    writeFileSync(path, '{')
    expect(() => botToolCredentialMetadata(folder, 'bad')).toThrow()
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
