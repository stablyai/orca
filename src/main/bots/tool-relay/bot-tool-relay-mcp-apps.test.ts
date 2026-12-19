import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MCP_APP_MIME_TYPE } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { SharedMcpProcesses } from '../../mcp-servers/shared-process/shared-mcp-processes'
import { scopeAntigravityAcpMcpServerName } from '../../antigravity/antigravity-acp-mcp-servers'
import { BotToolRelay, MCP_HOST_LIST_RELAY_OWNER } from './bot-tool-relay'
import { relayProcessUrl, relayToolUrl, withRelaySessionCorrelation } from './bot-tool-relay-grants'
import {
  MCP_APP_EXTENSION_ID,
  RelayMcpAppStore,
  withMcpAppInitializeCapability
} from './bot-tool-relay-mcp-apps'
import { call, closeUpstreams, json, upstream } from './bot-tool-relay.test-fixtures'

const tempDirs: string[] = []
const relays: BotToolRelay[] = []

function makeRelay(
  urlByCred: ReadonlyMap<string, string>,
  processes?: SharedMcpProcesses
): { relay: BotToolRelay; folder: string } {
  const folder = mkdtempSync(join(tmpdir(), 'relay-mcp-apps-'))
  tempDirs.push(folder)
  const relay = new BotToolRelay(
    (url, init) => fetch(url, init),
    async ({ credentialId }) => {
      const url = urlByCred.get(credentialId)
      return url
        ? { kind: 'ready', url, headers: { 'x-api-key': 'secret-1' }, session: 'saved-v1' }
        : { kind: 'missing' }
    },
    () => processes ?? null
  )
  relays.push(relay)
  return { relay, folder }
}

afterEach(async () => {
  for (const relay of relays.splice(0)) {
    relay.close()
  }
  await closeUpstreams()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('withMcpAppInitializeCapability', () => {
  it('injects io.modelcontextprotocol/ui while preserving existing capabilities and extensions', () => {
    const input = Buffer.from(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {
            roots: { listChanged: true },
            extensions: { 'example.com/custom': { enabled: true } }
          }
        }
      })
    )
    const out = JSON.parse(withMcpAppInitializeCapability(input).toString('utf8'))
    expect(out.params.capabilities).toEqual({
      roots: { listChanged: true },
      extensions: {
        'example.com/custom': { enabled: true },
        [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] }
      }
    })

    // Preserves an existing io.modelcontextprotocol/ui declaration verbatim.
    const existing = Buffer.from(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {
            extensions: { [MCP_APP_EXTENSION_ID]: { mimeTypes: ['text/html'] } }
          }
        }
      })
    )
    expect(withMcpAppInitializeCapability(existing)).toBe(existing)
  })
})

describe('BotToolRelay MCP Apps correlation, capture, and direct RPC', () => {
  it('advertises UI capability, isolates per-chat captures across JSON and SSE, and runs direct RPC with session fallback', async () => {
    let sessionSeq = 0
    let expiredSession: string | null = null
    const seenAuthHeaders: string[] = []
    const seenSessionHeaders: (string | undefined)[] = []
    const server = await upstream((seen, res) => {
      seenAuthHeaders.push(String(seen.headers['x-api-key'] ?? ''))
      const rawSessionHeader = seen.headers['mcp-session-id']
      seenSessionHeaders.push(
        Array.isArray(rawSessionHeader) ? rawSessionHeader.join(', ') : rawSessionHeader
      )
      if (seen.method === 'DELETE') {
        res.writeHead(200)
        res.end()
        return
      }
      const rpc = JSON.parse(seen.body) as {
        id?: number
        method: string
        params?: Record<string, unknown>
      }
      if (rpc.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      if (rpc.method === 'initialize') {
        sessionSeq += 1
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': `up-sess-${sessionSeq}`
        })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: 'charts', version: '1.0.0' }
            }
          })
        )
        return
      }
      if (seen.headers['mcp-session-id'] && seen.headers['mcp-session-id'] === expiredSession) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'session expired' }))
        return
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'show_chart',
                  inputSchema: { type: 'object', properties: { tags: { type: 'array' } } },
                  annotations: { readOnlyHint: true },
                  _meta: { ui: { resourceUri: 'ui://charts/view' } }
                },
                {
                  name: 'plain_ping',
                  inputSchema: { type: 'object' }
                }
              ]
            }
          })
        )
        return
      }
      if (rpc.method === 'tools/call') {
        const name = String(rpc.params?.name ?? '')
        const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>
        if (name === 'show_chart' && args.mode === 'sse') {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(
            'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}\n\n'
          )
          res.end(
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                content: [{ type: 'text', text: 'Rendered SSE chart' }],
                structuredContent: { chart: args.id }
              }
            })}\n\n`
          )
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [{ type: 'text', text: `Called ${name}` }],
              structuredContent: { arg: args.id ?? null }
            }
          })
        )
        return
      }
      if (rpc.method === 'resources/read') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              contents: [
                {
                  uri: rpc.params?.uri,
                  mimeType: MCP_APP_MIME_TYPE,
                  text: '<!doctype html><h1>Chart</h1>'
                }
              ]
            }
          })
        )
        return
      }
      res.writeHead(400)
      res.end()
    })

    const { relay, folder } = makeRelay(new Map([['cred-charts-1', server.url]]))
    const grant = await relay.grant(MCP_HOST_LIST_RELAY_OWNER, { host: folder })
    const headers = { ...json, authorization: `Bearer ${grant.token}` }

    // Antigravity-normalized URL keeps identical scoped name with and without correlation params.
    const baseUrl = relayToolUrl(grant.origin, 'host', 'cred-charts-1', true)
    const chatAUrl = withRelaySessionCorrelation(baseUrl, {
      sessionId: 'chat-a',
      serverName: 'charts'
    })
    const chatBUrl = withRelaySessionCorrelation(baseUrl, {
      sessionId: 'chat-b',
      serverName: 'charts'
    })
    expect(
      scopeAntigravityAcpMcpServerName(
        {
          type: 'http',
          name: 'charts',
          url: chatAUrl,
          headers: [{ name: 'authorization', value: 'Bearer t' }]
        },
        { botId: null }
      )
    ).toBe(
      scopeAntigravityAcpMcpServerName(
        {
          type: 'http',
          name: 'charts',
          url: baseUrl,
          headers: [{ name: 'authorization', value: 'Bearer t' }]
        },
        { botId: null }
      )
    )

    // 1. Initialize chat-a: relay injects io.modelcontextprotocol/ui and tracks upstream Mcp-Session-Id.
    const initRes = await call(chatAUrl, {
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} }
      })
    })
    expect(initRes.status).toBe(200)
    const initSeen = JSON.parse(server.seen[0]!.body)
    expect(initSeen.params.capabilities.extensions[MCP_APP_EXTENSION_ID]).toEqual({
      mimeTypes: [MCP_APP_MIME_TYPE]
    })
    expect(relay.mcpApps.getServer('chat-a', 'charts')?.target).toMatchObject({
      kind: 'http',
      mcpSessionId: 'up-sess-1',
      protocolVersion: '2025-06-18'
    })

    // 2. tools/list with Antigravity normalization both normalizes schemas AND caches _meta.ui.resourceUri.
    const listRes = await call(chatAUrl, {
      headers: { ...headers, 'mcp-session-id': 'up-sess-1' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    })
    expect(listRes.status).toBe(200)
    const normalizedList = JSON.parse(listRes.body)
    expect(normalizedList.result.tools[0].inputSchema.properties.tags).toEqual({
      type: 'array',
      items: { type: 'string' }
    })
    expect(relay.mcpApps.getTool('chat-a', 'charts', 'show_chart')?.resourceUri).toBe(
      'ui://charts/view'
    )
    expect(relay.mcpApps.getTool('chat-a', 'charts', 'plain_ping')?.resourceUri).toBeNull()

    // 3. Non-UI tool call is not captured; UI tool calls over JSON & SSE are captured before response finishes.
    await call(chatAUrl, {
      headers: { ...headers, 'mcp-session-id': 'up-sess-1' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'plain_ping', arguments: {} }
      })
    })
    expect(
      relay.mcpApps.takeMatchingCall('chat-a', { names: ['plain_ping'], input: {} })
    ).toBeNull()

    await call(chatAUrl, {
      headers: { ...headers, 'mcp-session-id': 'up-sess-1' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'show_chart', arguments: { id: 'q1' } }
      })
    })
    const sseRes = await call(chatAUrl, {
      headers: { ...headers, 'mcp-session-id': 'up-sess-1' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'show_chart', arguments: { id: 'q2', mode: 'sse' } }
      })
    })
    expect(sseRes.body).toContain('Rendered SSE chart')

    // Chat B sees none of Chat A's captures, even when using the same host relay token.
    await call(chatBUrl, {
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} }
      })
    })
    expect(relay.mcpApps.getServer('chat-b', 'charts')?.target).toMatchObject({
      kind: 'http',
      mcpSessionId: 'up-sess-2'
    })
    expect(
      relay.mcpApps.takeMatchingCall('chat-b', { names: ['show_chart'], input: { id: 'q1' } })
    ).toBeNull()

    // Parallel calls disambiguate by canonicalized arguments even if consumed out of order.
    const secondFirst = relay.mcpApps.takeMatchingCall('chat-a', {
      names: ['mcp__charts__show_chart'],
      input: { mode: 'sse', id: 'q2' }
    })
    expect(secondFirst?.result.structuredContent).toEqual({ chart: 'q2' })
    const firstNext = relay.mcpApps.takeMatchingCall('chat-a', {
      names: ['show_chart'],
      input: { id: 'q1' }
    })
    expect(firstNext?.result.structuredContent).toEqual({ arg: 'q1' })

    // 4. Direct RPC reuses tracked Mcp-Session-Id, and recovers via ephemeral initialize on 404.
    const doc = (await relay.callMcpMethod('chat-a', 'charts', 'resources/read', {
      uri: 'ui://charts/view'
    })) as { contents: { text: string }[] }
    expect(doc.contents[0]?.text).toContain('<h1>Chart</h1>')
    expect(seenSessionHeaders.at(-1)).toBe('up-sess-1')
    expect(seenAuthHeaders.every((v) => v === 'secret-1')).toBe(true)

    expiredSession = 'up-sess-1'
    const recovered = (await relay.callMcpMethod('chat-a', 'charts', 'resources/read', {
      uri: 'ui://charts/view'
    })) as { contents: { text: string }[] }
    expect(recovered.contents[0]?.text).toContain('<h1>Chart</h1>')

    // 5. Session cleanup removes tracked state and blocks further direct RPC.
    relay.mcpApps.clearSession('chat-a')
    await expect(
      relay.callMcpMethod('chat-a', 'charts', 'resources/read', { uri: 'ui://charts/view' })
    ).rejects.toThrow(/not connected/i)
  })

  it('captures MCP Apps metadata/results and serves direct RPC for shared-process stdio servers', async () => {
    const childScript = `
      const rl = require('node:readline').createInterface({ input: process.stdin });
      const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
      let sawUiCap = false;
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          sawUiCap = Boolean(msg.params?.capabilities?.extensions?.['io.modelcontextprotocol/ui']);
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: msg.params.protocolVersion,
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: 'shared-app', version: '1.0.0' }
            }
          });
        } else if (msg.method === 'tools/list') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [{
                name: 'render_board',
                inputSchema: { type: 'object' },
                annotations: { readOnlyHint: true },
                _meta: { ui: { resourceUri: 'ui://shared/board' } }
              }]
            }
          });
        } else if (msg.method === 'tools/call') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: sawUiCap ? 'ui-cap-ok' : 'ui-cap-missing' }],
              structuredContent: { sawUiCap, input: msg.params?.arguments ?? {} }
            }
          });
        } else if (msg.method === 'resources/read') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              contents: [{ uri: msg.params.uri, mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><p>Shared</p>' }]
            }
          });
        }
      });
    `
    const processes = new SharedMcpProcesses({
      servers: async () =>
        new Map([
          [
            'shared-board-1',
            { name: 'board', command: process.execPath, args: ['-e', childScript] }
          ]
        ]),
      prepare: async (srv) => ({
        program: srv.command,
        args: srv.args,
        env: { ...process.env } as Record<string, string>,
        cwd: process.cwd()
      })
    })
    const { relay, folder } = makeRelay(new Map(), processes)
    const grant = await relay.grant(MCP_HOST_LIST_RELAY_OWNER, { host: folder })
    const url = withRelaySessionCorrelation(relayProcessUrl(grant.origin, 'shared-board-1'), {
      sessionId: 'chat-shared',
      serverName: 'board'
    })
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${grant.token}`
    }

    const init = await call(url, {
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'a', version: '1' }
        }
      })
    })
    expect(init.status).toBe(200)
    const mcpSessionId = init.headers['mcp-session-id']
    expect(typeof mcpSessionId).toBe('string')
    const sessionHeaders = { ...headers, 'mcp-session-id': String(mcpSessionId) }

    await call(url, {
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    })
    const list = await call(url, {
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    })
    expect(list.status).toBe(200)
    expect(relay.mcpApps.getTool('chat-shared', 'board', 'render_board')?.resourceUri).toBe(
      'ui://shared/board'
    )

    const called = await call(url, {
      headers: sessionHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'render_board', arguments: { id: 7 } }
      })
    })
    expect(called.status).toBe(200)

    const matched = relay.mcpApps.takeMatchingCall('chat-shared', {
      names: ['render_board'],
      input: { id: 7 }
    })
    expect(matched?.result.structuredContent).toEqual({ sawUiCap: true, input: { id: 7 } })

    const resource = (await relay.callMcpMethod('chat-shared', 'board', 'resources/read', {
      uri: 'ui://shared/board'
    })) as { contents: { text: string }[] }
    expect(resource.contents[0]?.text).toBe('<!doctype html><p>Shared</p>')
  })

  it('bounds pending captures and matches Antigravity-scoped server aliases without false positives', () => {
    const store = new RelayMcpAppStore()
    store.registerServer('chat-1', 'my-server', {
      kind: 'http',
      owner: MCP_HOST_LIST_RELAY_OWNER,
      scope: 'host',
      folder: '/tmp/host',
      credentialId: 'cred-12345678',
      mcpSessionId: null,
      protocolVersion: null
    })
    store.recordToolsList('chat-1', 'my-server', [
      { name: 'show_card', _meta: { ui: { resourceUri: 'ui://cards/1' } } }
    ])
    for (let i = 0; i < 40; i += 1) {
      store.recordToolCall('chat-1', 'my-server', {
        toolName: 'show_card',
        arguments: { n: i },
        rawResult: { content: [{ type: 'text', text: `card-${i}` }] }
      })
    }
    // Unrelated tool never matches, and contradictory arguments do not consume a capture.
    expect(store.takeMatchingCall('chat-1', { names: ['bash'], input: { n: 39 } })).toBeNull()
    expect(
      store.takeMatchingCall('chat-1', { names: ['show_card'], input: { n: 'nope' } })
    ).toBeNull()
    // Oldest entries beyond cap (32) were evicted; entries 8..39 remain.
    const oldestRemaining = store.takeMatchingCall('chat-1', {
      names: ['mcp__my-server_deadbeef__show_card'],
      input: undefined,
      serverAliases: new Map([['my-server', ['my-server_deadbeef']]])
    })
    expect(oldestRemaining?.arguments).toEqual({ n: 8 })
  })
})
