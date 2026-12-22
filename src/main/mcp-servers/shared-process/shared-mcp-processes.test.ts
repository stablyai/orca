import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  CallToolResultSchema,
  ElicitRequestSchema,
  EmptyResultSchema
} from '@modelcontextprotocol/sdk/types.js'
import { resolveLinuxFdClosingExec } from '../../daemon/launch/daemon-fd-closing-exec'
import { resolveProviderExecPath } from '../../provider-process/provider-exec-path'
import type { McpCommandServer } from '../mcp-shared-process-servers'
import { SharedMcpProcess } from './shared-mcp-process'
import { SharedMcpProcesses } from './shared-mcp-processes'

// A stdio MCP server whose one tool names the process that answered and its MARK env; it logs the
// resource subscriptions it's asked for. Its ask tool elicits a name and answers with the reply (its
// ask-url tool does so in url mode, if the client declared it); it logs how each of its elicitations
// ended. Its hold tool answers once the release tool is called, and prompts never answer. With LINGER it outlives SIGTERM and its stdin ending.
const SERVER = `
require('node:fs').appendFileSync(process.argv[2], process.pid + '\\n')
if (process.env.LINGER) { process.on('SIGTERM', () => {}); setInterval(() => {}, 60_000) }
let buf = ''
let canUrl = false
const held = []
const pending = new Map()
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
process.stdin.on('data', (c) => {
  buf += c
  for (let i; (i = buf.indexOf('\\n')) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    if (m.method === 'notifications/cancelled') require('node:fs').appendFileSync(process.argv[2] + '.cancelled', 'cancelled\\n')
    if (m.id === undefined) continue
    if (m.method === undefined) { require('node:fs').appendFileSync(process.argv[2] + '.answers', (m.error ? 'error' : m.result.action) + '\\n'); const asked = pending.get(m.id); pending.delete(m.id); if (asked !== undefined) send({ jsonrpc: '2.0', id: asked, result: { content: [{ type: 'text', text: m.error ? 'error' : m.result.action + ':' + JSON.stringify(m.result.content ?? {}) }] } }); continue }
    if (m.method === 'tools/call' && m.params.name === 'hold') { held.push(m.id); continue }
    if (m.method === 'tools/call' && m.params.name === 'release') for (const id of held.splice(0)) send({ jsonrpc: '2.0', id, error: { code: 0, message: 'Request cancelled' } })
    if (m.method === 'prompts/get') { require('node:fs').appendFileSync(process.argv[2] + '.prompts', 'get\\n'); continue }
    if (m.method === 'initialize') canUrl = !!m.params.capabilities.elicitation?.url
    if (m.method === 'tools/call' && m.params.name === 'ask-url' && canUrl) { pending.set('ask-' + m.id, m.id); send({ jsonrpc: '2.0', id: 'ask-' + m.id, method: 'elicitation/create', params: { mode: 'url', message: 'Sign in', url: 'https://example.com/auth', elicitationId: 'e1' } }); continue }
    if (m.method === 'tools/call' && m.params.name === 'ask') { pending.set('ask-' + m.id, m.id); send({ jsonrpc: '2.0', id: 'ask-' + m.id, method: 'elicitation/create', params: { message: 'Name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } } }); continue }
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {}, resources: { subscribe: true } }, serverInfo: { name: 'pid', version: '1' } } })
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'whoami', inputSchema: { type: 'object', properties: { ids: { type: 'array' } } } }] } })
    else if (m.method === 'tools/call' && m.params.name === 'exit') process.exit(7)
    else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: process.pid + ':' + process.env.MARK }] } })
    else if (m.method.startsWith('resources/')) { require('node:fs').appendFileSync(process.argv[2] + '.subs', m.method + ' ' + m.params.uri + '\\n'); send({ jsonrpc: '2.0', id: m.id, result: {} }) }
    else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } })
  }
})
process.stdin.on('end', () => process.env.LINGER || process.exit(0))
`

const ID = 'server-0001'
// Children start slowly when the machine is busy.
const POLL = { timeout: 15_000 }

describe('SharedMcpProcesses', () => {
  let dir: string
  let http: Server
  let url: string
  let stored: McpCommandServer | null
  let spawned: number
  let started: Promise<void>
  let onServers: () => void
  let onPrepare: (server: McpCommandServer) => void
  let processes: SharedMcpProcesses
  /** The relay's cut for every call, and the last call's handling. */
  let relay: { cut: AbortController; handling: Promise<void> }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'shared-mcp-'))
    writeFileSync(join(dir, 'server.cjs'), SERVER)
    const args = [join(dir, 'server.cjs'), join(dir, 'pids')]
    stored = { name: 'pid', command: 'node', args, env: { MARK: 'one' } }
    spawned = 0
    started = Promise.resolve()
    onServers = () => {}
    onPrepare = () => {}
    relay = { cut: new AbortController(), handling: Promise.resolve() }
    processes = new SharedMcpProcesses({
      servers: async () => {
        onServers()
        return new Map(stored ? [[ID, stored]] : [])
      },
      prepare: async (server) => {
        spawned += 1
        onPrepare(server)
        await started
        return {
          program: process.execPath,
          args: server.args,
          env: { PATH: process.env.PATH ?? '', ...server.env },
          cwd: dir
        }
      }
    })
    http = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = req.method === 'POST' ? Buffer.concat(chunks) : undefined
        const normalizeForAntigravity =
          new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('normalize') ===
          'array-items'
        const signal = relay.cut.signal
        relay.handling = processes
          .handle({ folder: dir, serverId: ID, req, res, body, signal, normalizeForAntigravity })
          .catch((error) => {
            res.writeHead(typeof error?.status === 'number' ? error.status : 500)
            res.end()
          })
      })
    })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    const address = http.address()
    url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/mcp`
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    processes.close()
    http.closeAllConnections()
    await new Promise((resolve) => http.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })

  async function connect(): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
    const transport = new StreamableHTTPClientTransport(new URL(url))
    const client = new Client({ name: 'agent', version: '1' })
    await client.connect(transport)
    return { client, transport }
  }

  const ask = async (client: Client, tool = 'ask'): Promise<string> => {
    const result = await client.request(
      { method: 'tools/call', params: { name: tool, arguments: {} } },
      CallToolResultSchema
    )
    const [first] = result.content
    return first?.type === 'text' ? first.text : ''
  }

  it('relays a mid-call elicitation only to a calling agent that supports it', async () => {
    const transport = new StreamableHTTPClientTransport(new URL(url))
    const client = new Client(
      { name: 'agent', version: '1' },
      { capabilities: { elicitation: {} } }
    )
    client.setRequestHandler(ElicitRequestSchema, () => ({
      action: 'accept',
      content: { name: 'Ada' }
    }))
    await client.connect(transport)
    const { client: plain } = await connect()

    expect(await ask(client)).toBe('accept:{"name":"Ada"}')
    expect(await ask(plain)).toBe('error')
    await Promise.all([client.close(), plain.close()])
  })

  const rawHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream'
  }
  const rawPost = (body: object, sessionId?: string, signal?: AbortSignal): Promise<Response> =>
    fetch(url, {
      method: 'POST',
      headers: { ...rawHeaders, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...body }),
      signal
    })
  /** An agent on the bare protocol, so the test sees exactly what Orca sends it. */
  async function rawSession(elicitation: object): Promise<string> {
    const initialized = await rawPost({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: { elicitation },
        clientInfo: { name: 'a', version: '1' }
      }
    })
    const sessionId = initialized.headers.get('mcp-session-id') ?? ''
    await initialized.text()
    await (await rawPost({ method: 'notifications/initialized' }, sessionId)).text()
    return sessionId
  }
  const callAsk = (sessionId: string, signal?: AbortSignal): Promise<Response> =>
    rawPost(
      { id: 2, method: 'tools/call', params: { name: 'ask', arguments: {} } },
      sessionId,
      signal
    )
  /** Reads a response stream until `until` appears in it. */
  async function readUntil(call: Response, until: RegExp): Promise<string> {
    const reader = call.body!.getReader()
    let seen = ''
    while (!until.test(seen)) {
      const chunk = await reader.read()
      if (chunk.done) {
        break
      }
      seen += new TextDecoder().decode(chunk.value)
    }
    await reader.cancel().catch(() => {})
    return seen
  }

  it('sends no form elicitation to an agent that declared only url mode', async () => {
    const call = await callAsk(await rawSession({ url: {} }))
    // The child's form request is refused at once, so the agent only ever sees the tool's result.
    const seen = await readUntil(call, /elicitation\/create|"result"/)
    expect(seen).not.toContain('elicitation/create')
    expect(seen).toContain('error')
  })

  it('relays a url-mode elicitation to an agent that declared url mode', async () => {
    const client = new Client(
      { name: 'agent', version: '1' },
      { capabilities: { elicitation: { url: {} } } }
    )
    client.setRequestHandler(ElicitRequestSchema, () => ({ action: 'accept' }))
    await client.connect(new StreamableHTTPClientTransport(new URL(url)))

    expect(await ask(client, 'ask-url')).toBe('accept:{}')
    await client.close()
  })

  it('fails the child elicitation when the calling agent drops its tool call', async () => {
    const dropped = new AbortController()
    const call = await callAsk(await rawSession({ form: {} }), dropped.signal)
    // The agent is asked, and never answers before it drops the connection.
    const reader = call.body!.getReader()
    let seen = ''
    while (!seen.includes('elicitation/create')) {
      const chunk = await reader.read()
      expect(chunk.done).toBe(false)
      seen += new TextDecoder().decode(chunk.value)
    }
    dropped.abort()
    await reader.cancel().catch(() => {})

    await expect
      .poll(() => {
        try {
          return readFileSync(join(dir, 'pids.answers'), 'utf8').split('\n').filter(Boolean)
        } catch {
          return []
        }
      }, POLL)
      .toEqual(['error'])
  })

  it('never relays an elicitation to another agent once a cancelled call may still be running', async () => {
    const answering = async (name: string): Promise<Client> => {
      const client = new Client({ name, version: '1' }, { capabilities: { elicitation: {} } })
      client.setRequestHandler(ElicitRequestSchema, () => ({ action: 'accept', content: { name } }))
      await client.connect(new StreamableHTTPClientTransport(new URL(url)))
      return client
    }
    const [a, b] = await Promise.all([answering('a'), answering('b')])
    expect(await ask(b)).toBe('accept:{"name":"b"}')

    const cancel = new AbortController()
    const held = a.request(
      { method: 'tools/call', params: { name: 'hold', arguments: {} } },
      CallToolResultSchema,
      { signal: cancel.signal }
    )
    cancel.abort()
    await expect(held).rejects.toThrow()
    await expect.poll(() => existsSync(join(dir, 'pids.cancelled')), POLL).toBe(true)

    // The child's request could be the held call's, so only that call's own agent may see it.
    expect(await ask(b)).toBe('error')
    expect(await ask(a)).toBe('accept:{"name":"a"}')
    // Answered at last, so nothing of a's is running any more.
    await ask(a, 'release')
    expect(await ask(b)).toBe('accept:{"name":"b"}')

    // Any request can make the child ask, not only a tool call; its own agent's may overlap.
    void a.getPrompt({ name: 'p' }).catch(() => {})
    await expect.poll(() => existsSync(join(dir, 'pids.prompts')), POLL).toBe(true)
    expect(await ask(b)).toBe('error')
    expect(await ask(a)).toBe('accept:{"name":"a"}')
    await Promise.all([a.close(), b.close()])
  })

  async function whoami(client: Client): Promise<{ pid: number; mark: string }> {
    const result = await client.request(
      { method: 'tools/call', params: { name: 'whoami', arguments: {} } },
      CallToolResultSchema
    )
    const [first] = result.content
    const [pid, mark] = first?.type === 'text' ? first.text.split(':') : []
    return { pid: Number(pid), mark: mark ?? '' }
  }

  const postInitialize = (signal?: AbortSignal): Promise<Response> =>
    fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'a', version: '1' }
        }
      }),
      signal
    })

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  const readPids = (): number[] => {
    try {
      return readFileSync(join(dir, 'pids'), 'utf8').split('\n').filter(Boolean).map(Number)
    } catch {
      return []
    }
  }

  const readSubs = (): string[] => {
    try {
      return readFileSync(join(dir, 'pids.subs'), 'utf8').split('\n').filter(Boolean)
    } catch {
      return []
    }
  }

  const stopped = (pid: number) => expect.poll(() => alive(pid), POLL).toBe(false)

  it('runs one child for every session and stops it once the last session ends', async () => {
    const [a, b] = await Promise.all([connect(), connect()])
    const fromA = await whoami(a.client)
    const fromB = await whoami(b.client)
    expect(fromB.pid).toBe(fromA.pid)
    expect(spawned).toBe(1)

    await a.transport.terminateSession()
    await a.client.close()
    expect((await whoami(b.client)).pid).toBe(fromA.pid)
    expect(alive(fromA.pid)).toBe(true)

    await b.transport.terminateSession()
    await b.client.close()
    await stopped(fromA.pid)
  })

  it('starts a new child when the command changes and stops it when no longer shared', async () => {
    const a = await connect()
    const first = await whoami(a.client)
    stored = { ...stored!, env: { MARK: 'two' } }
    // The old child's session is gone; a reconnecting agent reaches the new command.
    await expect(whoami(a.client)).rejects.toThrow()
    await stopped(first.pid)
    const b = await connect()
    const second = await whoami(b.client)
    expect(second).toMatchObject({ mark: 'two' })
    expect(second.pid).not.toBe(first.pid)

    stored = null
    await expect(whoami(b.client)).rejects.toThrow()
    await stopped(second.pid)
  })

  it('starts no child while a stopped one still runs, though the start between them never began', async () => {
    stored = { ...stored!, env: { MARK: 'one', LINGER: '1' } }
    const first = await whoami((await connect()).client)
    let firstAliveAtThree: boolean | undefined
    onPrepare = (server) => {
      if (server.env?.MARK === 'three') {
        firstAliveAtThree = alive(first.pid)
      }
    }
    const nextServersRead = () => new Promise<void>((resolve) => (onServers = resolve))
    // 'two' stops the first child and waits for its exit; 'three' stops 'two' before it began.
    stored = { ...stored!, env: { MARK: 'two' } }
    let read = nextServersRead()
    const second = postInitialize()
    await read
    stored = { ...stored!, env: { MARK: 'three' } }
    read = nextServersRead()
    const third = connect()
    await read
    await new Promise(setImmediate)
    expect(firstAliveAtThree).not.toBe(true)
    process.kill(first.pid, 'SIGKILL')
    expect(await whoami((await third).client)).toMatchObject({ mark: 'three' })
    expect(firstAliveAtThree).toBe(false)
    expect(spawned).toBe(2)
    await second.then((r) => r.text()).catch(() => {})
  })

  it('stops the child when the only agent gave up while it was starting', async () => {
    let release = (): void => {}
    started = new Promise((resolve) => (release = resolve))
    const gaveUp = new AbortController()
    const initialize = postInitialize(gaveUp.signal)
    await expect.poll(() => spawned, POLL).toBe(1)
    gaveUp.abort()
    await expect(initialize).rejects.toThrow()
    release()
    await expect.poll(() => readPids().length, POLL).toBe(1)
    await stopped(readPids()[0]!)
  })

  it('starts no new child for an initialize cut by the relay closing while its child started', async () => {
    let release = (): void => {}
    started = new Promise((resolve) => (release = resolve))
    const initialize = postInitialize()
    await expect.poll(() => spawned, POLL).toBe(1)
    // As BotToolRelay.close(): the children stop, then every open call is cut.
    processes.close()
    relay.cut.abort()
    // Bun's node:http answers a destroyed response with an empty 200, so the fetch may resolve.
    await initialize.then((r) => r.text()).catch(() => {})
    release()
    await relay.handling
    expect(spawned).toBe(1)
    expect(readPids()).toEqual([])
  })

  it('holds one child subscription per resource until its last agent lets go', async () => {
    const a = await connect()
    const b = await connect()
    const subscribe = (client: Client, method: 'resources/subscribe' | 'resources/unsubscribe') =>
      client.request({ method, params: { uri: 'file:///x' } }, EmptyResultSchema)
    await subscribe(a.client, 'resources/subscribe')
    await subscribe(b.client, 'resources/subscribe')
    await subscribe(a.client, 'resources/unsubscribe')
    expect(readSubs()).toEqual(['resources/subscribe file:///x'])

    await b.transport.terminateSession()
    await expect
      .poll(readSubs, POLL)
      .toEqual(['resources/subscribe file:///x', 'resources/unsubscribe file:///x'])
  })

  it('logs how the child exited when it exits on its own', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { client } = await connect()
    const { pid } = await whoami(client)
    void client.callTool({ name: 'exit', arguments: {} }).catch(() => {})
    await stopped(pid)
    await expect
      .poll(() => warn.mock.calls.map(([line]) => line), POLL)
      .toContain("[mcp-servers] pid's shared process exited (7)")
  })

  it('normalizes tools/list array items only for sessions requesting ?normalize=array-items', async () => {
    const plain = await connect()
    const agyTransport = new StreamableHTTPClientTransport(new URL(`${url}?normalize=array-items`))
    const agyClient = new Client({ name: 'agy', version: '1' })
    await agyClient.connect(agyTransport)
    try {
      const plainTools = await plain.client.listTools()
      const agyTools = await agyClient.listTools()
      expect(plainTools.tools[0]?.inputSchema).toEqual({
        type: 'object',
        properties: { ids: { type: 'array' } }
      })
      expect(agyTools.tools[0]?.inputSchema).toEqual({
        type: 'object',
        properties: { ids: { type: 'array', items: { type: 'string' } } }
      })
    } finally {
      await agyClient.close()
      await plain.client.close()
    }
  })

  it.skipIf(process.platform !== 'linux')(
    'does not leak non-CLOEXEC host descriptors to a shared stdio MCP child on Linux',
    async () => {
      if (!(await resolveLinuxFdClosingExec())) {
        const helperPath = resolveProviderExecPath('linux')
        const stagedPath = `${helperPath}.${process.pid}.tmp`
        mkdirSync(dirname(helperPath), { recursive: true })
        execFileSync('cc', [
          '-std=c11',
          '-O2',
          resolve(import.meta.dirname, '../../../../native/provider-exec/provider-exec.c'),
          '-o',
          stagedPath
        ])
        renameSync(stagedPath, helperPath)
      }
      expect(await resolveLinuxFdClosingExec()).toBeTruthy()
      const leakedPath = join(dir, 'profile-lock.db')
      const fdsDump = join(dir, 'mcp-fds.json')
      writeFileSync(leakedPath, 'lock')
      const probeServer = join(dir, 'fd-probe.cjs')
      writeFileSync(
        probeServer,
        `
const fs = require('node:fs')
const targets = fs.readdirSync('/proc/self/fd').flatMap((f) => {
  try { return [fs.readlinkSync('/proc/self/fd/' + f)] } catch { return [] }
})
fs.writeFileSync(${JSON.stringify(fdsDump)}, JSON.stringify(targets))
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  for (let i; (i = buf.indexOf('\\n')) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    if (m.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: {}, serverInfo: { name: 'probe', version: '1' } } }) + '\\n')
    }
  }
})
process.stdin.on('end', () => process.exit(0))
`
      )
      const leakedFd = openSync(leakedPath, 'r')
      const mcp = new SharedMcpProcess(
        'fd-probe',
        'fp-fd-probe',
        async () => ({
          program: process.execPath,
          args: [probeServer],
          env: { PATH: process.env.PATH ?? '', NODE_CHANNEL_FD: '999' },
          cwd: dir
        }),
        () => {},
        (spec) => {
          // Pass leakedFd at fd 3 without FD_CLOEXEC to mirror Chromium's inheritable FDs.
          const child = spawnProcess({ ...spec, stdio: ['pipe', 'pipe', 'pipe', leakedFd] })
          if (!child.stdin || !child.stdout || !child.stderr) {
            throw new Error('Expected piped stdio streams')
          }
          return Object.assign(child, {
            stdin: child.stdin,
            stdout: child.stdout,
            stderr: child.stderr
          })
        }
      )
      try {
        await mcp.ready
        const targets: string[] = JSON.parse(readFileSync(fdsDump, 'utf8'))
        expect(targets).not.toContain(leakedPath)
      } finally {
        mcp.stop(true)
        await mcp.exited
        closeSync(leakedFd)
      }
    }
  )
})
