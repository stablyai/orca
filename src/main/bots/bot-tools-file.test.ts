import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, it } from 'vitest'
import { botToolAppsOf } from '../../shared/bots/bot-connector-entries'
import { botToolDraftInput, draftFromServer } from '../../shared/bots/bot-tool-draft'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore
} from '../../shared/secure-storage/secret-store'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  botToolCredentialMetadata,
  botToolCredentialsPath,
  commitBotToolOAuth,
  newBotToolCredentialId,
  readBotToolCredential,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from './bot-tool-credentials'
import { readBotToolDetails } from './bot-tool-details'
import { addBotTool, updateBotTool, type BotToolsHome } from './bot-tools-host'
import { removeBotTool } from './bot-tools-removal'
import { sessionMcpLaunchTools } from '../mcp-servers/session-mcp-launch'
import {
  botOwnTools,
  botToolsPath,
  changeBotToolEntries,
  changeBotToolServers,
  currentBotToolsRevision,
  readBotToolServers,
  readBotToolsSnapshot,
  writeBotToolServers
} from './bot-tools-file'
import { advanceBotToolsEpoch, botToolsEpoch } from './bot-tools-revision'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('bot-tool-credentials-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`sealed(${text})`, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8').replace(/^sealed\((.*)\)$/, '$1'),
    describeProtectionGap: () => null
  })
})
afterEach(() => {
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const notion = { name: 'notion', url: 'https://mcp.notion.com/mcp' }
const SECRET = 'sk-live-secret-value'
const relay = {
  grant: async () => ({ origin: 'http://127.0.0.1:4100', token: 'bot-token' })
}

describe("a bot's tools file", () => {
  it('never remakes a home that is gone, while the host list still makes its own folder', async () => {
    const root = tempDir('bot-tools-gone-')
    const home = join(root, 'home')
    await expect(
      changeBotToolServers(home, () => [{ ...notion, headers: { authorization: SECRET } }])
    ).rejects.toThrow("This bot's folder was moved or deleted.")
    expect(existsSync(home)).toBe(false)
    expect(existsSync(botToolCredentialsPath(home))).toBe(false)

    const hostList = join(root, 'host-list')
    await changeBotToolEntries(hostList, () => [{ server: notion }])
    expect(await readBotToolServers(hostList)).toEqual([notion])
  })

  it('signs no tool out when its removal is refused because the home is gone', async () => {
    const root = tempDir('bot-tools-gone-')
    const script = join(root, 'cli.cjs')
    const ran = join(root, 'ran')
    writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "")`)
    const cli: BotToolsHome = {
      agent: 'claude',
      botId: 'scout',
      folder: join(root, 'home'),
      signInFolder: root,
      otherBotFolders: [],
      command: process.execPath,
      prefixArgs: [script],
      env: {},
      accountHome: null
    }
    await expect(removeBotTool(cli, 'notion')).rejects.toThrow(
      "This bot's folder was moved or deleted."
    )
    expect(existsSync(ran)).toBe(false)
  })

  it("gives a session in the bot's home its servers and the bot's token", async () => {
    const folder = tempDir('bot-tools-file-')
    await writeBotToolServers(folder, [notion])
    const { tools } = await sessionMcpLaunchTools(
      { id: 'scout' },
      { provider: 'grok', location: { workspaceId: folderWorkspaceKey('scout-home') } },
      folder,
      { relay }
    )
    expect(tools.servers).toEqual([notion])
    expect(tools.env).toEqual({ ORCA_BOT_TOOLS_TOKEN: 'bot-token' })
  })

  it('lists every URL server as an app, one with headers too, and no command', async () => {
    const folder = tempDir('bot-tools-file-')
    await writeBotToolServers(folder, [
      { ...notion, headers: { authorization: SECRET } },
      { name: 'linear', url: 'https://mcp.linear.app/mcp' },
      { name: 'sentry', command: 'npx', args: ['-y', '@sentry/mcp-server'] },
      { name: 'composio', url: 'https://backend.composio.dev/tool_router/abc-123/mcp' }
    ])
    const own = botOwnTools(await readBotToolServers(folder), folder)
    expect(botToolAppsOf(own, {}).map((app) => app.tool.name)).toEqual(['notion', 'linear'])
  })

  it('keeps header values out of the file, sealed in the host store bound to the address', async () => {
    const folder = tempDir('bot-tools-file-')
    await writeBotToolServers(folder, [{ ...notion, headers: { authorization: SECRET } }])
    const text = readFileSync(botToolsPath(folder), 'utf8')
    expect(text).not.toContain(SECRET)
    const [server] = await readBotToolServers(folder)
    expect(server).toMatchObject({ name: 'notion', url: notion.url })
    expect(server && 'headers' in server ? server.headers : undefined).toBeUndefined()
    const id = server && 'credential' in server ? server.credential : undefined
    expect(id).toBeTruthy()
    expect(readFileSync(botToolCredentialsPath(folder), 'utf8')).not.toContain(SECRET)
    expect(readBotToolCredential(folder, id!)).toEqual({
      url: notion.url,
      headers: { authorization: SECRET }
    })
  })

  it('moves values an older Orca left inline the first time the file is read', async () => {
    const folder = tempDir('bot-tools-file-')
    mkdirSync(join(folder, '.orca'), { recursive: true })
    writeFileSync(
      botToolsPath(folder),
      JSON.stringify({
        servers: [{ ...notion, transport: 'http', headers: { 'x-api-key': SECRET } }]
      })
    )
    const [server] = await readBotToolServers(folder)
    expect(readFileSync(botToolsPath(folder), 'utf8')).not.toContain(SECRET)
    const id = server && 'credential' in server ? server.credential : ''
    expect(readBotToolCredential(folder, id!)?.headers).toEqual({ 'x-api-key': SECRET })
    // Read again: nothing left to move, the same credential stays.
    expect(await readBotToolServers(folder)).toEqual([server])
  })

  // A hand edit pointed a signed-in row elsewhere and left values inline: the row starts a new
  // sign-in for its address instead of every read of the file being refused.
  it('reads a row whose sign-in is for another address, with values left inline', async () => {
    const folder = tempDir('bot-tools-file-')
    const credential = newBotToolCredentialId()
    commitBotToolOAuth(folder, credential, () => ({
      url: 'https://elsewhere.example.com/mcp',
      grant: 0,
      record: { resource: 'https://elsewhere.example.com/mcp' }
    }))
    mkdirSync(join(folder, '.orca'), { recursive: true })
    writeFileSync(
      botToolsPath(folder),
      JSON.stringify({
        servers: [{ ...notion, transport: 'http', credential, headers: { 'x-api-key': SECRET } }]
      })
    )
    const [server] = await readBotToolServers(folder)
    expect(readFileSync(botToolsPath(folder), 'utf8')).not.toContain(SECRET)
    const id = server && 'credential' in server ? server.credential : ''
    expect(id).not.toBe(credential)
    expect(readBotToolOAuth(folder, id!)?.url).toBe(notion.url)
  })

  it("drops a removed tool's saved values", async () => {
    const folder = tempDir('bot-tools-file-')
    await writeBotToolServers(folder, [{ ...notion, headers: { authorization: SECRET } }])
    const [server] = await readBotToolServers(folder)
    const id = server && 'credential' in server ? server.credential! : ''
    await changeBotToolServers(folder, () => [])
    expect(readBotToolCredential(folder, id)).toBeNull()
  })
})

const signedInNotion = async () => {
  const folder = tempDir('bot-tools-file-')
  const home: BotToolsHome = {
    botId: 'bot',
    folder,
    signInFolder: folder,
    otherBotFolders: [],
    agent: 'gemini'
  }
  const id = newBotToolCredentialId()
  await addBotTool(
    home,
    { ...notion, transport: 'http', credential: id },
    new Map([[id, { url: notion.url, signIn: true as const }]])
  )
  const tokens = { access_token: 'access', token_type: 'bearer' }
  commitBotToolOAuth(folder, id, (current) => ({
    url: notion.url,
    grant: current!.grant + 1,
    record: { resource: notion.url, tokens }
  }))
  return { folder, home, id, tokens }
}

describe('an edited tool', () => {
  it('keeps its credential id, so a running chat’s relay address gets the new value', async () => {
    const folder = tempDir('bot-tools-file-')
    const tool = { ...notion, headers: { authorization: SECRET } }
    await writeBotToolServers(folder, [tool])
    const [before] = await readBotToolServers(folder)
    const id = before && 'credential' in before ? before.credential! : ''
    const details = await readBotToolDetails(folder, 'notion')
    expect(details.server).toEqual({
      ...notion,
      transport: 'http',
      headers: [{ key: 'authorization', configured: true }],
      credentialKind: 'headers',
      credentialRevision: expect.stringMatching(/.+/)
    })
    expect(JSON.stringify(details)).not.toContain(SECRET)
    await writeBotToolServers(folder, [tool])
    expect((await readBotToolDetails(folder, 'notion')).server).toEqual(details.server)
    await changeBotToolServers(
      folder,
      (servers) =>
        servers.map(() => ({
          name: 'renamed',
          url: notion.url,
          headers: { authorization: 'rotated' }
        })),
      undefined,
      { from: 'notion', to: 'renamed' }
    )
    const [after] = await readBotToolServers(folder)
    expect(after && 'credential' in after ? after.credential : null).toBe(id)
    expect(readBotToolCredential(folder, id)?.headers).toEqual({ authorization: 'rotated' })
    const rotated = await readBotToolDetails(folder, 'renamed')
    assert('url' in rotated.server && 'url' in details.server)
    expect(rotated.server.credentialRevision).toMatch(/.+/)
    expect(rotated.server.credentialRevision).not.toBe(details.server.credentialRevision)
    expect(JSON.stringify(rotated)).not.toContain('rotated')
  })

  it('reads the source metadata and editor version from the same store snapshot', async () => {
    const folder = tempDir('bot-tools-file-')
    const id = newBotToolCredentialId()
    await changeBotToolServers(
      folder,
      () => [{ ...notion, credential: id }],
      undefined,
      undefined,
      new Map([[id, { url: notion.url, headers: {}, source: 'private-hub' }]])
    )
    const expected = await readBotToolDetails(folder, 'notion')
    expect(expected.server).toEqual({
      ...notion,
      transport: 'http',
      headers: [],
      credentialKind: 'source',
      credentialRevision: expect.stringMatching(/.+/)
    })
    expect(JSON.stringify(expected)).not.toContain('private-hub')
    const store = getSecretStore()
    setSecretStore({
      ...store,
      decryptString(bytes) {
        // Another writer removes the credential while the version is being computed.
        rmSync(botToolCredentialsPath(folder), { force: true })
        return store.decryptString(bytes)
      }
    })
    // Listing the tools alone must not open the entry.
    await readBotToolServers(folder)
    expect(await readBotToolDetails(folder, 'notion')).toEqual(expected)
    expect((await readBotToolDetails(folder, 'notion')).server).toMatchObject({
      headers: [],
      credentialKind: null,
      credentialRevision: null
    })
  })

  it('reports OAuth revisions without tokens even after sign-out', async () => {
    const { folder, id, tokens } = await signedInNotion()
    const signedIn = await readBotToolDetails(folder, 'notion')
    expect(signedIn.server).toEqual({
      ...notion,
      transport: 'http',
      headers: [],
      credentialKind: 'oauth',
      credentialRevision: 'oauth:2'
    })
    expect(JSON.stringify(signedIn)).not.toContain(tokens.access_token)
    commitBotToolOAuth(folder, id, () => ({
      url: notion.url,
      grant: 2,
      record: { resource: notion.url }
    }))
    expect((await readBotToolDetails(folder, 'notion')).server).toEqual({
      ...signedIn.server,
      credentialRevision: 'oauth:3'
    })
  })

  it('masks unavailable HTTP credentials and keeps credential metadata off commands', async () => {
    const folder = tempDir('bot-tools-file-')
    const command = { name: 'local', command: 'npx', args: ['server'] }
    await writeBotToolServers(folder, [
      notion,
      { ...notion, name: 'locked', headers: { authorization: SECRET } },
      { ...command, env: { KEY: SECRET } }
    ])
    _resetSecretStoreForTests()
    for (const name of ['notion', 'locked']) {
      expect((await readBotToolDetails(folder, name)).server).toEqual({
        name,
        url: notion.url,
        transport: 'http',
        headers: [],
        credentialKind: null,
        credentialRevision: null
      })
    }
    expect((await readBotToolDetails(folder, 'local')).server).toStrictEqual({
      ...command,
      env: [{ key: 'KEY', configured: true }]
    })
  })

  it('keeps its Orca sign-in when the editor saves it unchanged', async () => {
    const { folder, home, id, tokens } = await signedInNotion()
    const { version, server } = await readBotToolDetails(folder, 'notion')

    await updateBotTool(home, 'notion', version, botToolDraftInput(draftFromServer(server)))

    const [after] = await readBotToolServers(folder)
    expect(after && 'credential' in after ? after.credential : null).toBe(id)
    expect(readBotToolOAuth(folder, id)?.record.tokens).toEqual(tokens)
  })

  it('keeps its Orca sign-in when a save adding a header row is refused', async () => {
    const { folder, home, id, tokens } = await signedInNotion()
    const { version } = await readBotToolDetails(folder, 'notion')

    await expect(
      updateBotTool(home, 'notion', version, {
        name: 'notion',
        url: notion.url,
        transport: 'http',
        headers: [{ key: 'x-extra', value: 'one' }]
      })
    ).rejects.toThrow('Orca signs in to this tool')

    const [after] = await readBotToolServers(folder)
    expect(after && 'credential' in after ? after.credential : null).toBe(id)
    expect(readBotToolOAuth(folder, id)?.record.tokens).toEqual(tokens)
  })

  it('drops saved header values the editor removed', async () => {
    const folder = tempDir('bot-tools-file-')
    const home: BotToolsHome = {
      botId: 'bot',
      folder,
      signInFolder: folder,
      otherBotFolders: [],
      agent: 'gemini'
    }
    await writeBotToolServers(folder, [{ ...notion, headers: { authorization: SECRET } }])
    const [before] = await readBotToolServers(folder)
    const id = before && 'credential' in before ? before.credential! : ''
    const { version, server } = await readBotToolDetails(folder, 'notion')

    await updateBotTool(
      home,
      'notion',
      version,
      botToolDraftInput({ ...draftFromServer(server), headers: [] })
    )

    const [after] = await readBotToolServers(folder)
    expect(after && 'credential' in after ? after.credential : undefined).toBeUndefined()
    expect(readBotToolCredential(folder, id)).toBeNull()
  })
})

describe('saving a tool', () => {
  it('changes the editor version on a header-only edit, so a stale editor is refused', async () => {
    const folder = tempDir('bot-tools-file-')
    const tool = { ...notion, transport: 'http' as const }
    await writeBotToolServers(folder, [{ ...tool, headers: { authorization: 'one' } }])
    const before = (await readBotToolsSnapshot(folder)).version
    await changeBotToolServers(folder, () => [{ ...tool, headers: { authorization: 'two' } }])
    const after = (await readBotToolsSnapshot(folder)).version
    expect(after).not.toBe(before)
    await expect(
      changeBotToolServers(folder, () => [{ ...tool, headers: { authorization: 'three' } }], before)
    ).rejects.toThrow('Tools changed')
  })

  // Windows ignores folder modes, and the atomic writer retries permission errors there.
  it.skipIf(process.platform === 'win32')(
    'leaves the saved values as they were when the file write throws',
    async () => {
      const folder = tempDir('bot-tools-file-')
      await writeBotToolServers(folder, [
        { ...notion, url: 'https://old.test/mcp', headers: { authorization: 'old' } }
      ])
      const [server] = await readBotToolServers(folder)
      const id = server && 'credential' in server ? server.credential! : ''
      const before = botToolCredentialMetadata(folder, id)
      expect(before.credentialRevision).toMatch(/.+/)
      chmodSync(join(folder, '.orca'), 0o500)
      try {
        await expect(
          changeBotToolServers(folder, () => [
            { ...notion, url: 'https://new.test/mcp', headers: { authorization: 'new' } }
          ])
        ).rejects.toThrow()
      } finally {
        chmodSync(join(folder, '.orca'), 0o700)
      }
      expect(readBotToolCredential(folder, id)).toEqual({
        url: 'https://old.test/mcp',
        headers: { authorization: 'old' }
      })
      expect(botToolCredentialMetadata(folder, id)).toEqual(before)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'counts a removal whose saved values fail to drop after the file is written',
    async () => {
      const folder = tempDir('bot-tools-file-')
      await writeBotToolServers(folder, [{ ...notion, headers: { authorization: SECRET } }])
      const epoch = botToolsEpoch(folder)
      const store = dirname(botToolCredentialsPath(folder))
      chmodSync(store, 0o500)
      try {
        await expect(changeBotToolServers(folder, () => [])).rejects.toThrow()
      } finally {
        chmodSync(store, 0o700)
      }
      expect(await readBotToolServers(folder)).toEqual([])
      expect(botToolsEpoch(folder)).toBe(epoch + 1)
    }
  )
})

describe('the tools a chat launched with', () => {
  const launch = (
    folder: string,
    provider = 'codex',
    workspaceId = folderWorkspaceKey('scout-home')
  ) =>
    sessionMcpLaunchTools({ id: 'scout' }, { provider, location: { workspaceId } }, folder, {
      relay
    }).then(({ launched }) => ({ launched: launched?.bot }))

  it('changes the revision when the first tool is added and the last tool is removed', async () => {
    const folder = tempDir('bot-tools-revision-')
    const { launched: empty } = await launch(folder)
    expect(empty).not.toBeNull()

    await writeBotToolServers(folder, [notion])

    const { launched: configured } = await launch(folder)
    expect(configured).not.toBeNull()
    expect(configured?.revision).not.toBe(empty?.revision)
    expect(configured?.epoch).not.toBe(empty?.epoch)

    await writeBotToolServers(folder, [])

    expect(await currentBotToolsRevision(folder)).not.toBe(configured?.revision)
  })

  it('counts a finished sign-in, and an edit made outside Orca, as a change', async () => {
    const folder = tempDir('bot-tools-revision-')
    await writeBotToolServers(folder, [notion])
    const { launched } = await launch(folder)
    expect(await currentBotToolsRevision(folder)).toBe(launched?.revision)

    advanceBotToolsEpoch(folder)
    expect(await currentBotToolsRevision(folder)).not.toBe(launched?.revision)

    const signedIn = await launch(folder)
    writeFileSync(
      botToolsPath(folder),
      JSON.stringify({ servers: [{ name: 'linear', url: 'https://mcp.linear.app/mcp' }] })
    )
    expect(await currentBotToolsRevision(folder)).not.toBe(signedIn.launched?.revision)
    expect(botToolsEpoch(folder)).toBe(signedIn.launched?.epoch)
  })
})
