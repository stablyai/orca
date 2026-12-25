import { mkdtempSync, rmSync } from 'node:fs'
import { request, type IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests } from '../../../shared/secure-storage/secret-store'
import { changeBotToolCredentials, useBotToolCredentialsRoot } from '../bot-tool-credentials'
import { botToolCredentialSource } from '../tool-oauth/bot-tool-credential-source'
import { readToolRelayFrontKept } from '../../daemon/tool-relay-front/daemon-tool-relay-kept-grants'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { launchProviderRelayFrontPin } from '../../provider-relay/provider-relay-front-pins'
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

  it('leaves browser fetch metadata behind, which Node’s fetch sends and Electron’s turns into CORS', async () => {
    const sent: Headers[] = []
    relay.close()
    relay = new BotToolRelay((url, init) => {
      sent.push(new Headers(init.headers))
      return fetch(url, init)
    })
    const tool = await upstream((_seen, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"jsonrpc":"2.0","id":1,"result":{}}')
    })
    const bot = await botWith(tool.url)
    const answer = await call(bot.address, {
      headers: {
        ...json,
        authorization: `Bearer ${bot.token}`,
        'mcp-session-id': 's1',
        'mcp-protocol-version': '2025-06-18',
        'accept-language': '*',
        'user-agent': 'node',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'cross-site',
        'sec-fetch-dest': 'empty'
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
    })
    expect(answer.status).toBe(200)
    expect(Object.fromEntries(sent[0] ?? [])).toEqual({
      ...json,
      'mcp-session-id': 's1',
      'mcp-protocol-version': '2025-06-18',
      'accept-language': '*',
      'user-agent': 'node',
      'x-api-key': SECRET
    })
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

  it('stops the upstream call when the agent goes away, and reads no further than the agent takes', async () => {
    // Far more than any socket and fetch buffers between the three hops can hold.
    const REPLY_BYTES = 128 * 1024 * 1024
    let written = 0
    let waitingToDrain = false
    let upstreamClosed = false
    const tool = await upstream((_seen, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.on('close', () => (upstreamClosed = true))
      const chunk = `data: ${'x'.repeat(256 * 1024)}\n\n`
      const pump = () => {
        while (written < REPLY_BYTES && !upstreamClosed) {
          written += chunk.length
          if (!res.write(chunk)) {
            waitingToDrain = true
            res.once('drain', () => {
              waitingToDrain = false
              pump()
            })
            return
          }
        }
      }
      pump()
    })
    const bot = await botWith(tool.url)
    const req = request(bot.address, {
      method: 'GET',
      headers: { accept: 'text/event-stream', authorization: `Bearer ${bot.token}` }
    })
    req.on('error', () => {})
    req.end()
    const response = await new Promise<IncomingMessage>((resolve) => req.on('response', resolve))
    response.pause()
    // The tool's server ends up stalled on the relay, which waits on the agent: what it has sent
    // stays flat across several checks while the agent reads nothing.
    let seen = -1
    let flatChecks = 0
    await vi.waitFor(
      () => {
        flatChecks = waitingToDrain && written === seen ? flatChecks + 1 : 0
        seen = written
        expect(flatChecks).toBeGreaterThanOrEqual(5)
      },
      { timeout: 20_000, interval: 100 }
    )
    // Stalled well before the end: the relay never read the reply ahead of the agent.
    expect(written).toBeLessThan(REPLY_BYTES)
    req.destroy()
    await vi.waitFor(() => expect(upstreamClosed).toBe(true))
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

  it('names the bot by its identity key, which opens no tool and ends with the relay key', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const folder = toolsFolder(tool.url, 'cred-notion')
    const { origin, token, identity } = await relay.grant('scout', { bot: folder })
    expect(identity).not.toBe(token)
    const reach = (key: string) =>
      call(`${origin}/bot-tools/cred-notion/mcp`, {
        headers: { ...json, authorization: `Bearer ${key}` },
        body: '{}'
      }).then((answer) => answer.status)
    expect(await reach(identity)).toBe(401)
    expect(await reach(token)).toBe(200)
    expect(relay.botOf(identity)).toBe('scout')
    expect(relay.botOf(token)).toBe('scout')
    expect((await relay.grant('scout', { bot: folder })).identity).toBe(identity)
    await relay.revoke('scout')
    expect(relay.botOf(identity)).toBeNull()
    expect(await reach(token)).toBe(401)
  })

  it('hands a kept agent’s identity key over to a restarted app with its relay key', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const folder = toolsFolder(tool.url, 'cred-notion')
    const { token, identity } = await relay.grant('scout', { bot: folder })
    const sent = { grants: [{ owner: 'scout', token, folders: { bot: folder }, identity }] }
    // The daemon start reads what the spawn sent and hands it back unchanged.
    const held = readToolRelayFrontKept(JSON.parse(JSON.stringify(sent)))
    expect(held).toEqual(sent)
    relay.close()
    relay = new BotToolRelay((url, init) => fetch(url, init))
    const client = new DaemonClient({ socketPath: '/nowhere.sock', tokenPath: '/nowhere.token' })
    relay.kept.adopt(client, [{ relayId: 'r-1', chatKey: 'chat-1', ...held! }])
    expect(relay.botOf(identity)).toBe('scout')
    expect(relay.kept.of(identity)).toBeUndefined()
    expect(relay.kept.of(token)?.folders).toEqual({ bot: folder })
    // A new launch of the bot in this run keeps the kept pair, so its commands name the bot alike.
    const next = await relay.grant('scout', { bot: folder })
    expect(next).toMatchObject({ token, identity })
    // A daemon start from before the split hands back a relay key alone; it still names its bot.
    relay.kept.adopt(client, [
      {
        relayId: 'r-2',
        chatKey: 'chat-2',
        grants: [{ owner: 'other', token: 'old-key', folders: {} }]
      }
    ])
    expect(relay.botOf('old-key')).toBe('other')
    expect(relay.botOf(identity)).toBe('scout')
  })

  it('never makes a kept relay key from before the split the key of new launches', () => {
    const grants = new RelayGrants()
    grants.adopt('scout', 'pre-split-key', { bot: '/bots/scout' })
    const next = grants.grant('scout', { bot: '/bots/scout' })
    expect(next.token).not.toBe('pre-split-key')
    // The pre-split agent's own key still names its bot while its agent runs.
    expect(grants.ownerOf('pre-split-key')).toBe('scout')
  })

  it('keeps one identity for a relay key handed back both with and without it', () => {
    const grants = new RelayGrants()
    grants.adopt('scout', 'kept-key', { bot: '/bots/scout' })
    grants.adopt('scout', 'kept-key', { bot: '/bots/scout' }, 'kept-identity')
    expect(grants.grant('scout', { bot: '/bots/scout' })).toEqual({
      token: 'kept-key',
      identity: 'kept-identity'
    })
  })

  it('lets one identity name a relay key handed back twice with different identities', () => {
    const grants = new RelayGrants()
    grants.adopt('scout', 'kept-key', { bot: '/bots/scout' }, 'first-identity')
    grants.adopt('scout', 'kept-key', { bot: '/bots/scout' }, 'second-identity')
    const named = ['first-identity', 'second-identity'].filter(
      (identity) => grants.ownerOf(identity) === 'scout'
    )
    expect(named).toHaveLength(1)
  })

  it('keeps a bot whose deletion failed after its revoke able to launch', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const folder = toolsFolder(tool.url, 'cred-notion')
    const before = await relay.grant('scout', { bot: folder })
    await relay.revoke('scout')
    const after = await relay.grant('scout', { bot: folder })
    expect(after.token).not.toBe(before.token)
    expect(relay.botOf(after.identity)).toBe('scout')
  })

  it('hands a launch’s keys to its daemon start through the staged front grant', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const folder = toolsFolder(tool.url, 'cred-notion')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grant reads only origin and daemonInstance of a front.
    const stubFront = { origin: 'http://127.0.0.1:4200', daemonInstance: 'daemon-start-1' } as never
    vi.spyOn(relay.kept.fronts, 'current').mockResolvedValue(stubFront)
    const keepFor = { chatKey: 'chat-1', cwd: folder }
    const { token, identity, front } = await relay.grant('scout', { bot: folder }, { keepFor })
    expect(front).toBe('daemon-start-1')
    const pin = launchProviderRelayFrontPin({ chatKey: 'chat-1' }, {})
    // What the spawn sends crosses to the daemon as JSON, which keeps what it reads.
    const held = readToolRelayFrontKept(JSON.parse(JSON.stringify(pin?.kept)))
    relay.close()
    relay = new BotToolRelay((url, init) => fetch(url, init))
    const client = new DaemonClient({ socketPath: '/nowhere.sock', tokenPath: '/nowhere.token' })
    relay.kept.adopt(client, [{ relayId: 'r-1', chatKey: 'chat-1', ...held! }])
    expect(relay.botOf(identity)).toBe('scout')
    expect(relay.kept.of(identity)).toBeUndefined()
    expect(relay.kept.of(token)?.owner).toBe('scout')
    // The handed-back pair is the bot's for this run, so its next launch reuses both keys.
    expect(await relay.grant('scout', { bot: folder })).toMatchObject({ token, identity })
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

  it.each([307, 308])('follows a %i on the same origin with the same call', async (status) => {
    const tool = await upstream((seen, res) => {
      if (seen.path === '/mcp') {
        res.writeHead(status, { location: '/mcp/docs/abc?v=1' }).end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"result":"page"}')
    })
    const bot = await botWith(tool.url)
    const answer = await call(bot.address, {
      headers: { ...json, authorization: `Bearer ${bot.token}`, 'mcp-session-id': 's1' },
      body: '{"method":"tools/call"}'
    })
    expect(answer).toMatchObject({ status: 200, body: '{"result":"page"}' })
    expect(tool.seen.map(({ path }) => path)).toEqual(['/mcp', '/mcp/docs/abc?v=1'])
    expect(tool.seen[1]).toMatchObject({
      method: 'POST',
      body: '{"method":"tools/call"}',
      headers: { 'x-api-key': SECRET, 'mcp-session-id': 's1' }
    })
    expect(tool.seen[1]?.headers.authorization).toBeUndefined()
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

  it('streams an event stream as it arrives', async () => {
    let finish: () => void = () => {}
    const tool = await upstream((_seen, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: first\n\n')
      finish = () => res.end('data: last\n\n')
    })
    const bot = await botWith(tool.url)
    const first = await new Promise<string>((resolve, reject) => {
      const req = request(
        bot.address,
        {
          method: 'GET',
          headers: { accept: 'text/event-stream', authorization: `Bearer ${bot.token}` }
        },
        (res) => {
          res.once('data', (chunk) => {
            resolve(String(chunk))
            finish()
            res.resume()
          })
        }
      )
      req.on('error', reject)
      req.end()
    })
    expect(first).toContain('first')
  })

  it('makes the client start over when the tool’s upstream changed under its session', async () => {
    const tool = await upstream((_seen, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' })
      res.end('{}')
    })
    const bot = await botWith(tool.url)
    const headers = { ...json, authorization: `Bearer ${bot.token}` }
    await call(bot.address, { headers, body: '{}' })
    changeBotToolCredentials(
      bot.folder,
      new Map([['cred-notion', { url: tool.url, headers: { 'x-api-key': 'rotated' } }]])
    )
    const stale = await call(bot.address, {
      headers: { ...headers, 'mcp-session-id': 's1' },
      body: '{}'
    })
    expect(stale.status).toBe(404)
  })

  it('refuses a request body over the cap', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    const bot = await botWith(tool.url)
    const answer = await call(bot.address, {
      headers: { ...json, authorization: `Bearer ${bot.token}` },
      body: 'x'.repeat(16 * 1024 * 1024 + 1)
    })
    expect(answer.status).toBe(413)
    expect(tool.seen).toHaveLength(0)
  })
})

describe('a tool whose headers come from a source', () => {
  it('adds the source’s current headers, and refuses when the source has none', async () => {
    const tool = await upstream((_seen, res) => res.end('{}'))
    let key: string | null = 'hub-key-1'
    relay.close()
    relay = new BotToolRelay(
      (url, init) => fetch(url, init),
      botToolCredentialSource({ hub: () => (key ? { 'x-api-key': key } : null) })
    )
    const folder = mkdtempSync(join(tmpdir(), 'relay-bot-'))
    dirs.push(folder)
    changeBotToolCredentials(
      folder,
      new Map([['cred-hub-1', { url: tool.url, headers: {}, source: 'hub' }]])
    )
    writeToolsFile(folder, { 'cred-hub-1': tool.url })
    const { origin, token } = await relay.grant('scout', { bot: folder })
    const address = `${origin}/bot-tools/cred-hub-1/mcp`
    const headers = { ...json, authorization: `Bearer ${token}` }
    await call(address, { headers, body: '{}' })
    key = 'hub-key-2'
    await call(address, { headers, body: '{}' })
    expect(tool.seen.map((seen) => seen.headers['x-api-key'])).toEqual(['hub-key-1', 'hub-key-2'])
    key = null
    expect((await call(address, { headers, body: '{}' })).status).toBe(502)
  })
})

describe('tools/list array items normalization for Antigravity', () => {
  const TOOLS_LIST_PAYLOAD = JSON.stringify({
    jsonrpc: '2.0',
    id: 7,
    result: {
      tools: [
        {
          name: 'bulk_orders',
          inputSchema: {
            type: 'object',
            properties: {
              order_ids: { type: 'array' },
              product_ids: { type: ['array', 'null'] }
            }
          }
        }
      ]
    }
  })

  it('normalizes JSON and SSE tools/list responses only when ?normalize=array-items is set', async () => {
    let mode: 'json' | 'sse' | 'sse-bom' = 'json'
    const tool = await upstream((_seen, res) => {
      if (mode === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(TOOLS_LIST_PAYLOAD)
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (mode === 'sse-bom') {
        res.end(`\uFEFFdata: ${TOOLS_LIST_PAYLOAD}\n\n`)
        return
      }
      res.write(': keepalive\n\n')
      res.write(`event: message\ndata: ${TOOLS_LIST_PAYLOAD}\n\n`)
      res.end()
    })
    const bot = await botWith(tool.url)
    const reqBody = '{"jsonrpc":"2.0","id":7,"method":"tools/list"}'
    const headers = { ...json, authorization: `Bearer ${bot.token}` }

    // Non-Antigravity caller (no query param) receives exact raw response without `items`.
    const plain = await call(bot.address, { headers, body: reqBody })
    expect(plain.status).toBe(200)
    expect(plain.body).toBe(TOOLS_LIST_PAYLOAD)

    // Antigravity caller over application/json gets `items: { type: 'string' }`.
    const normalizedJson = await call(`${bot.address}?normalize=array-items`, {
      headers,
      body: reqBody
    })
    expect(normalizedJson.status).toBe(200)
    expect(JSON.parse(normalizedJson.body).result.tools[0].inputSchema.properties).toEqual({
      order_ids: { type: 'array', items: { type: 'string' } },
      product_ids: { type: ['array', 'null'], items: { type: 'string' } }
    })

    // Antigravity caller over text/event-stream (including bare CR and post-list passthrough).
    mode = 'sse'
    const normalizedSse = await call(`${bot.address}?normalize=array-items`, {
      headers,
      body: reqBody
    })
    expect(normalizedSse.status).toBe(200)
    expect(normalizedSse.body).toContain(': keepalive\n\n')
    const dataLine = normalizedSse.body
      .split('\n')
      .find((line) => line.startsWith('data: '))
      ?.slice(6)
    expect(JSON.parse(dataLine!).result.tools[0].inputSchema.properties).toEqual({
      order_ids: { type: 'array', items: { type: 'string' } },
      product_ids: { type: ['array', 'null'], items: { type: 'string' } }
    })

    // Leading UTF-8 BOM at SSE stream start is ignored for field recognition.
    mode = 'sse-bom'
    const bomSse = await call(`${bot.address}?normalize=array-items`, { headers, body: reqBody })
    expect(bomSse.status).toBe(200)
    const bomData = bomSse.body
      .replace(/^\uFEFF/, '')
      .trim()
      .slice(6)
    expect(JSON.parse(bomData).result.tools[0].inputSchema.properties.order_ids).toEqual({
      type: 'array',
      items: { type: 'string' }
    })
  })
})
