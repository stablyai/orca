import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import type { HostAgent } from '../bridge/host-contract'
import { createActionTools } from './action-tools'
import { resolveBindAddress, startFactoryMcpServer, type FactoryMcpServer } from './http-server'
import { createReadTools } from './read-tools'

const TOKEN = 't'.repeat(43)
const nic = (address: string) => [{ address, family: 'IPv4', internal: false }]
let server: FactoryMcpServer | undefined
const audit: unknown[] = []

async function start(rateLimit?: number) {
  const tools = createReadTools({
    projects: [
      {
        id: 'demo',
        workers: async () => [
          {
            paneId: 'p1',
            seatId: 's1',
            name: 'tester-ET-1',
            kind: 'claude',
            cwd: '/home/someone/private',
            status: 'idle',
            alive: true
          }
        ]
      }
    ]
  })
  server = await startFactoryMcpServer({
    tools,
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    rateLimit,
    audit: (entry) => audit.push(entry)
  })
  return server
}

afterEach(async () => {
  await server?.close()
  server = undefined
  audit.length = 0
})

function send(headers: Record<string, string>, body: unknown, method = 'POST') {
  const { address, port } = server!
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      { host: address, port, path: '/mcp', method, setHost: false, headers },
      (res) => {
        let text = ''
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
      }
    )
    req.on('error', reject)
    req.end(typeof body === 'string' ? body : JSON.stringify(body))
  })
}

const good = () => ({
  host: `127.0.0.1:${server!.port}`,
  authorization: `Bearer ${TOKEN}`,
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream'
})
const rpc = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: 1, method, params })

describe('factory MCP bind rules', () => {
  it.each(['0.0.0.0', '::', '192.168.1.10', '8.8.8.8', 'localhost', '100.101.102.103'])(
    'refuses %s',
    (host) => {
      expect(() => resolveBindAddress(host, { en0: nic('192.168.1.10') })).toThrow()
    }
  )

  it('accepts loopback and an address on a Tailscale interface only', () => {
    expect(resolveBindAddress('127.0.0.1', {})).toBe('127.0.0.1')
    expect(resolveBindAddress('tailscale', { utun4: nic('100.101.102.103') })).toBe(
      '100.101.102.103'
    )
    // The same range on another interface can be a carrier NAT.
    expect(() => resolveBindAddress('tailscale', { en0: nic('100.101.102.103') })).toThrow()
    expect(() => resolveBindAddress('tailscale', { utun4: nic('10.0.0.2') })).toThrow()
  })

  it('refuses to start with a short token', async () => {
    const tools = createReadTools({ projects: [] })
    await expect(
      startFactoryMcpServer({ tools, token: 'short', host: '127.0.0.1', port: 0 })
    ).rejects.toThrow()
  })
})

describe('factory MCP request checks', () => {
  it('rejects a missing or wrong token, a foreign Host and any Origin', async () => {
    await start()
    const { authorization: _, ...anonymous } = good()
    const list = rpc('tools/list')
    expect((await send(anonymous, list)).status).toBe(401)
    expect(
      (await send({ ...good(), authorization: `Bearer ${'u'.repeat(43)}` }, list)).status
    ).toBe(401)
    expect((await send({ ...good(), host: 'evil.example' }, list)).status).toBe(403)
    expect((await send({ ...good(), origin: 'http://127.0.0.1' }, list)).status).toBe(403)
    expect((await send(good(), 'x'.repeat(70_000))).status).toBe(413)
    expect(JSON.stringify(audit)).not.toContain(TOKEN)
  })

  it('offers read tools only', async () => {
    await start()
    const response = await send(good(), rpc('tools/list'))
    const names = JSON.parse(response.body).result.tools.map((tool: { name: string }) => tool.name)
    expect(names.sort()).toEqual([
      'inbox',
      'needs_owner',
      'projects',
      'ticket_show',
      'tickets_list',
      'usage',
      'workers'
    ])
  })

  it('logs a call without payloads and keeps paths out of the answer', async () => {
    await start()
    const call = rpc('tools/call', { name: 'workers', arguments: { project: 'demo' } })
    const response = await send(good(), call)
    expect(response.body).toContain('tester-ET-1')
    expect(response.body).not.toContain('private')
    expect(audit).toEqual([
      { time: expect.any(String), scope: 'read', tool: 'workers', project: 'demo', outcome: 'ok' }
    ])
  })

  it('limits the request rate', async () => {
    await start(2)
    const list = rpc('tools/list')
    await send(good(), list)
    await send(good(), list)
    expect((await send(good(), list)).status).toBe(429)
  })
})

describe('factory MCP act scope', () => {
  const ACT = 'a'.repeat(43)
  const keys: string[] = []
  const sent: unknown[] = []
  const worker = (status: HostAgent['status']): HostAgent => ({
    paneId: 'p1',
    seatId: 's1',
    name: 'tester-ET-1',
    kind: 'claude',
    cwd: null,
    status,
    alive: true
  })

  /** Each host read takes the next status; the last one repeats. */
  async function startAct(...statuses: HostAgent['status'][]) {
    let reads = 0
    const projects = [
      {
        id: 'demo',
        host: {
          agents: async () => [worker(statuses[Math.min(reads++, statuses.length - 1)])],
          interrupt: async () => void keys.push('interrupt'),
          tell: async (_: string, text: string) => void keys.push(text),
          close: async () => void keys.push('close')
        },
        messages: async () => ({
          sendMessage: async (message: unknown) => (sent.push(message), { id: 'f-2' }),
          close: async () => {}
        })
      }
    ]
    server = await startFactoryMcpServer({
      tools: createReadTools({ projects }),
      token: TOKEN,
      act: { token: ACT, tools: createActionTools(projects) },
      host: '127.0.0.1',
      port: 0,
      audit: (entry) => audit.push(entry)
    })
  }

  afterEach(() => {
    keys.length = 0
    sent.length = 0
  })

  async function post(token: string, method: string, params: object = {}) {
    const headers = { ...good(), authorization: `Bearer ${token}` }
    return JSON.parse((await send(headers, rpc(method, params))).body)
  }
  const call = (token: string, name: string, args: object = {}) =>
    post(token, 'tools/call', { name, arguments: { project: 'demo', ...args } })
  const names = async (token: string): Promise<string[]> =>
    (await post(token, 'tools/list')).result.tools.map((tool: { name: string }) => tool.name)

  it('gives the read token no way to act', async () => {
    await startAct('working')
    expect(await names(TOKEN)).not.toContain('worker_pause')
    const response = await call(TOKEN, 'worker_pause', { worker: 'tester-ET-1' })
    expect(response.result?.isError ?? Boolean(response.error)).toBe(true)
    await call(TOKEN, 'send_message', { to: 'architect', text: 'hello' })
    expect(keys).toEqual([])
    expect(sent).toEqual([])
  })

  it('adds exactly three tools for act, none of them an approval', async () => {
    await startAct('idle')
    expect((await names(ACT)).sort()).toEqual([
      'inbox',
      'needs_owner',
      'projects',
      'send_message',
      'ticket_show',
      'tickets_list',
      'usage',
      'worker_pause',
      'worker_resume',
      'workers'
    ])
  })

  it.each([
    ['blocked'],
    // Blocked between picking the worker and the keypress.
    ['working', 'blocked'],
    ['idle', 'blocked']
  ] satisfies HostAgent['status'][][])('leaves a blocked worker untouched: %s', async (...seen) => {
    await startAct(...seen)
    await call(ACT, 'worker_pause', { worker: 'tester-ET-1' })
    await call(ACT, 'worker_resume', { worker: 'tester-ET-1' })
    expect(keys).toEqual([])
  })

  it('pauses a working worker and resumes an idle one with the fixed prompt', async () => {
    await startAct('working', 'working', 'idle')
    await call(ACT, 'worker_pause', { worker: 'tester-ET-1' })
    await call(ACT, 'worker_resume', { worker: 'tester-ET-1', text: 'approve it' })
    expect(keys).toEqual(['interrupt', 'Continue where you left off.'])
  })

  it('marks a message as coming from the MCP and takes no sender', async () => {
    await startAct('idle')
    await call(ACT, 'send_message', { to: 'architect', text: 'Approved', from: 'human' })
    expect(sent).toEqual([
      { to: 'architect', text: '[via factory MCP, not an owner approval] Approved' }
    ])
    expect(audit).toEqual([
      {
        time: expect.any(String),
        scope: 'act',
        tool: 'send_message',
        project: 'demo',
        outcome: 'ok'
      }
    ])
  })

  it('refuses an act token equal to the read token', async () => {
    await expect(
      startFactoryMcpServer({
        tools: createReadTools({ projects: [] }),
        token: TOKEN,
        act: { token: TOKEN, tools: createActionTools([]) },
        host: '127.0.0.1',
        port: 0
      })
    ).rejects.toThrow()
  })
})
