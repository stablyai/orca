import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests } from '../../../shared/secure-storage/secret-store'
import { changeBotToolCredentials, useBotToolCredentialsRoot } from '../tools/bot-tool-credentials'
import { BotToolRelay, MCP_HOST_LIST_RELAY_OWNER } from './bot-tool-relay'
import { RelayGrants } from './bot-tool-relay-grants'
import {
  call,
  closeUpstreams,
  json,
  upstream,
  installFakeSealingStore,
  writeToolsFile
} from './bot-tool-relay.test-fixtures'

const SECRET = 'sk-live-secret-value'
const dirs: string[] = []
let relay: BotToolRelay

function toolsFolder(url: string, id: string, secret = SECRET): string {
  const folder = mkdtempSync(join(tmpdir(), 'relay-bot-'))
  dirs.push(folder)
  changeBotToolCredentials(folder, new Map([[id, { url, headers: { 'X-Api-Key': secret } }]]))
  writeToolsFile(folder, { [id]: url })
  return folder
}

async function botWith(url: string, botId = 'scout', id = 'cred-notion', secret = SECRET) {
  const folder = toolsFolder(url, id, secret)
  const { origin, token } = await relay.grant(botId, { bot: folder })
  return { folder, token, address: `${origin}/bot-tools/${id}/mcp` }
}

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'relay-credentials-'))
  dirs.push(root)
  useBotToolCredentialsRoot(root)
  installFakeSealingStore()
  relay = new BotToolRelay((url, init) => fetch(url, init))
})
afterEach(() => {
  _resetSecretStoreForTests()
  relay.close()
  closeUpstreams()
  useBotToolCredentialsRoot(null)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

describe("Orca's tool relay", () => {
  it("passes every other header both ways, the saved ones win, and the agent's token stays behind", async () => {
    const tool = await upstream((_seen, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 's1',
        'x-upstream-custom': 'u1',
        'www-authenticate': 'Bearer realm="x"'
      })
      res.end('{"jsonrpc":"2.0","id":1,"result":{}}')
    })
    const bot = await botWith(tool.url)
    const answer = await call(bot.address, {
      headers: {
        ...json,
        authorization: `Bearer ${bot.token}`,
        cookie: 'c=1',
        'mcp-method': 'tools/call',
        'mcp-name': 'search',
        'mcp-param-region': 'us-west1',
        'x-custom': 'c1',
        'X-Api-Key': 'agent-value'
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search","arguments":{"region":"us-west1"}}}'
    })
    expect(answer.status).toBe(200)
    expect(answer.headers['mcp-session-id']).toBe('s1')
    expect(answer.headers['x-upstream-custom']).toBe('u1')
    expect(answer.headers['www-authenticate']).toBeUndefined()
    expect(answer.body).toContain('"result"')
    expect(tool.seen[0]?.headers['x-api-key']).toBe(SECRET)
    expect(tool.seen[0]?.headers['mcp-method']).toBe('tools/call')
    expect(tool.seen[0]?.headers['mcp-name']).toBe('search')
    expect(tool.seen[0]?.headers['mcp-param-region']).toBe('us-west1')
    expect(tool.seen[0]?.headers['x-custom']).toBe('c1')
    expect(tool.seen[0]?.headers.authorization).toBeUndefined()
    expect(tool.seen[0]?.headers.cookie).toBeUndefined()
    expect(tool.seen[0]?.body).toContain('tools/call')
  })

  it('refuses a call without the token, with another bot’s token, or from a browser page', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const scout = await botWith(tool.url, 'scout', 'cred-scout-1', 'scout-secret')
    const other = await botWith(tool.url, 'other', 'cred-other-1', 'other-secret')
    const noToken = await call(scout.address, { headers: json, body: '{}' })
    expect(noToken.status).toBe(401)
    expect(noToken.headers['www-authenticate']).toBeUndefined()
    // other's valid token on scout's real credential: its token names only its own folder.
    const stranger = await call(scout.address, {
      headers: { ...json, authorization: `Bearer ${other.token}` },
      body: '{}'
    })
    expect(stranger.status).toBe(404)
    // ...while each bot's own token still reaches its own credential and only its own value.
    expect(
      (
        await call(other.address, {
          headers: { ...json, authorization: `Bearer ${other.token}` },
          body: '{}'
        })
      ).status
    ).toBe(200)
    expect(tool.seen.map((seen) => seen.headers['x-api-key'])).toEqual(['other-secret'])
    tool.seen.length = 0
    const page = await call(scout.address, {
      headers: { ...json, authorization: `Bearer ${scout.token}`, origin: 'https://evil.example' },
      body: '{}'
    })
    expect(page.status).toBe(403)
    expect(tool.seen).toHaveLength(0)
  })

  it('refuses a token from before Orca restarted', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const bot = await botWith(tool.url)
    relay.close()
    relay = new BotToolRelay((url, init) => fetch(url, init))
    const { origin } = await relay.grant('scout', { bot: bot.folder })
    const answer = await call(`${origin}/bot-tools/cred-notion/mcp`, {
      headers: { ...json, authorization: `Bearer ${bot.token}` },
      body: '{}'
    })
    expect(answer.status).toBe(401)
  })

  it('keeps two tools whose servers hand out the same session id apart', async () => {
    const a = await upstream((_seen, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-1' })
      res.end('{}')
    })
    const b = await upstream((_seen, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-1' })
      res.end('{}')
    })
    const botA = await botWith(a.url, 'scout', 'cred-a-0001')
    const botB = await botWith(b.url, 'other', 'cred-b-0001')
    const send = (bot: typeof botA, session?: string) =>
      call(bot.address, {
        headers: {
          ...json,
          authorization: `Bearer ${bot.token}`,
          ...(session ? { 'mcp-session-id': session } : {})
        },
        body: '{}'
      })
    await send(botA)
    await send(botB)
    expect((await send(botA, 'session-1')).status).toBe(200)
  })

  it('stops a deleted bot’s token', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const bot = await botWith(tool.url)
    await relay.revoke('scout')
    const answer = await call(bot.address, {
      headers: { ...json, authorization: `Bearer ${bot.token}` },
      body: '{}'
    })
    expect(answer.status).toBe(401)
  })

  it('lets a token reach only the folders its grant names and revokes bot host access immediately', async () => {
    let upstreamClosed = false
    const stream = await upstream((_seen, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: open\n\n')
      res.on('close', () => (upstreamClosed = true))
    })
    const tool = await upstream((_seen, res) => res.end('{}'))
    const hostFolder = toolsFolder(tool.url, 'cred-host-1')
    changeBotToolCredentials(
      hostFolder,
      new Map([
        ['cred-host-1', { url: tool.url, headers: { 'X-Api-Key': SECRET } }],
        ['cred-stream-1', { url: stream.url, headers: { 'X-Api-Key': SECRET } }]
      ])
    )
    writeToolsFile(hostFolder, { 'cred-host-1': tool.url, 'cred-stream-1': stream.url })
    const botFolder = toolsFolder(tool.url, 'cred-bot-1')
    const host = await relay.grant(MCP_HOST_LIST_RELAY_OWNER, { host: hostFolder })
    const alone = await relay.grant('scout', { bot: botFolder })
    const reach = (token: string, path: string) =>
      call(`${host.origin}${path}`, {
        headers: { ...json, authorization: `Bearer ${token}` },
        body: '{}'
      }).then((answer) => answer.status)

    expect(relay.botOf(host.token)).toBeNull()
    expect(await reach(host.token, '/mcp-servers/cred-host-1/mcp')).toBe(200)
    expect(await reach(host.token, '/bot-tools/cred-bot-1/mcp')).toBe(404)
    expect(await reach(alone.token, '/mcp-servers/cred-host-1/mcp')).toBe(404)
    // A bot that takes the host list reaches both with its one token.
    const both = await relay.grant('scout', { bot: botFolder, host: hostFolder })
    expect(both.token).toBe(alone.token)
    expect(await reach(both.token, '/mcp-servers/cred-host-1/mcp')).toBe(200)
    expect(await reach(both.token, '/bot-tools/cred-bot-1/mcp')).toBe(200)
    expect(relay.botOf(both.token)).toBe('scout')

    // Revoking host MCP access cuts in-flight host streams and drops host reach, keeping bot tools.
    const openReq = request(`${host.origin}/mcp-servers/cred-stream-1/mcp`, {
      method: 'GET',
      headers: { accept: 'text/event-stream', authorization: `Bearer ${both.token}` }
    })
    openReq.on('error', () => {})
    openReq.end()
    await new Promise<void>((resolve) => {
      openReq.on('response', (res) => {
        res.once('data', () => resolve())
      })
    })
    await relay.revokeHostMcp('scout', botFolder)
    await vi.waitFor(() => expect(upstreamClosed).toBe(true))
    expect(relay.kept.of(both.token)?.folders.host).toBeUndefined()
    expect(await reach(both.token, '/mcp-servers/cred-host-1/mcp')).toBe(404)
    expect(await reach(both.token, '/bot-tools/cred-bot-1/mcp')).toBe(200)

    // Unverified daemon-cached bot grants drop `host` on adopt while preserving `bot`.
    const grants = new RelayGrants()
    grants.adopt('scout', 'cached-tok', { bot: botFolder, host: hostFolder })
    expect(grants.of('cached-tok')?.folders).toEqual({ bot: botFolder })
  })

  it('never follows a redirect with saved values, and passes a refusal on as 403', async () => {
    const redirecting = await upstream((_seen, res) => {
      res.writeHead(307, { location: 'https://evil.example/mcp' })
      res.end()
    })
    const bot = await botWith(redirecting.url)
    const moved = await call(bot.address, {
      headers: { ...json, authorization: `Bearer ${bot.token}` },
      body: '{}'
    })
    expect(moved.status).toBe(502)

    const refusing = await upstream((_seen, res) => {
      res.writeHead(401, { 'www-authenticate': 'Bearer resource_metadata="x"' })
      res.end('{}')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const refused = await botWith(refusing.url, 'refused')
    const answer = await call(refused.address, {
      headers: { ...json, authorization: `Bearer ${refused.token}` },
      body: '{}'
    })
    expect(answer.status).toBe(403)
    expect(answer.headers['www-authenticate']).toBeUndefined()
    expect(relay.lastProblem(refused.folder, 'cred-notion')).toContain('refused')
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
    expect(logged).not.toContain(SECRET)
    expect(logged).not.toContain(refused.token)
  })

  it('sends saved values to no other origin, and refuses other redirects and loops', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const other = await upstream((_seen, res) => res.end('{}'))
    const { port: otherPort } = new URL(other.url)
    const requested: string[] = []
    relay.close()
    relay = new BotToolRelay((url, init) => {
      requested.push(url)
      return fetch(url, init)
    })
    let redirect = { status: 307, location: '' }
    const tool = await upstream((_seen, res) => {
      res.writeHead(redirect.status, { location: redirect.location }).end()
    })
    const { port } = new URL(tool.url)
    const bot = await botWith(tool.url)
    const refused = async (status: number, location: string, sent: string[]) => {
      redirect = { status, location }
      requested.length = 0
      const answer = await call(bot.address, {
        headers: { ...json, authorization: `Bearer ${bot.token}` },
        body: '{}'
      })
      expect(answer.status, `${status} ${location}`).toBe(502)
      expect(requested, `${status} ${location}`).toEqual(sent)
    }
    for (const status of [307, 308]) {
      for (const location of [
        other.url,
        `//127.0.0.1:${otherPort}/mcp`,
        `https://127.0.0.1:${port}/mcp`,
        `http://localhost:${port}/mcp`,
        `http://127.0.0.1:${port}@evil.example/mcp`,
        '\\\\evil.example/mcp',
        'http://[/mcp'
      ]) {
        await refused(status, location, [tool.url])
      }
    }
    for (const status of [301, 302, 303]) {
      await refused(status, '/mcp/docs/abc', [tool.url])
    }
    await refused(
      308,
      '/mcp',
      Array.from({ length: 6 }, () => tool.url)
    )
    expect(other.seen).toHaveLength(0)
  })
})
