import { execFileSync } from 'node:child_process'
import {
  closeSync,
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
import { CallToolResultSchema, EmptyResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { resolveLinuxFdClosingExec } from '../../daemon/launch/daemon-fd-closing-exec'
import { resolveProviderExecPath } from '../../provider-process/provider-exec-path'
import type { McpCommandServer } from '../mcp-shared-process-servers'
import { SharedMcpProcess } from './shared-mcp-process'
import { SharedMcpProcesses } from './shared-mcp-processes'

// A stdio MCP server whose one tool names the process that answered and its MARK env; it logs the
// resource subscriptions it's asked for.
const SERVER = `
require('node:fs').appendFileSync(process.argv[2], process.pid + '\\n')
let buf = ''
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
process.stdin.on('data', (c) => {
  buf += c
  for (let i; (i = buf.indexOf('\\n')) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    if (m.id === undefined) continue
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {}, resources: { subscribe: true } }, serverInfo: { name: 'pid', version: '1' } } })
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'whoami', inputSchema: { type: 'object', properties: { ids: { type: 'array' } } } }] } })
    else if (m.method === 'tools/call' && m.params.name === 'exit') process.exit(7)
    else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: process.pid + ':' + process.env.MARK }] } })
    else if (m.method.startsWith('resources/')) { require('node:fs').appendFileSync(process.argv[2] + '.subs', m.method + ' ' + m.params.uri + '\\n'); send({ jsonrpc: '2.0', id: m.id, result: {} }) }
    else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } })
  }
})
process.stdin.on('end', () => process.exit(0))
`

const ID = 'server-0001'
// Children start slowly when the machine is busy.
const POLL = { timeout: 15_000 }

// Like SERVER, but ignores SIGTERM/SIGINT and stdin end, so an exit stays pending until force-killed.
const IGNORE_TERM_SERVER = `
require('node:fs').appendFileSync(process.argv[2], process.pid + '\\n')
process.on('SIGTERM', () => {})
process.on('SIGINT', () => {})
let buf = ''
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
process.stdin.on('data', (c) => {
  buf += c
  for (let i; (i = buf.indexOf('\\n')) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    if (m.id === undefined) continue
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'pid', version: '1' } } })
    else if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: process.pid + ':' + process.env.MARK }] } })
    else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } })
  }
})
`

describe('SharedMcpProcesses', () => {
  let dir: string
  let http: Server
  let url: string
  let stored: McpCommandServer | null
  let spawned: number
  let started: Promise<void>
  let processes: SharedMcpProcesses
  /** The relay's cut for every call, and the last call's handling. */
  let relay: { cut: AbortController; handling: Promise<void> }
  /** Holds the next servers() read until released, after capturing its snapshot. */
  let readGate: Promise<void> | null
  let releaseRead: (() => void) | null
  let readsStarted: number
  /** When set, each prepare invocation records whether this pid was still alive. */
  let trackedPid: number
  let prepareSawTrackedAlive: boolean[]

  const holdNextServersRead = (): void => {
    readGate = new Promise((resolve) => {
      releaseRead = resolve
    })
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'shared-mcp-'))
    writeFileSync(join(dir, 'server.cjs'), SERVER)
    const args = [join(dir, 'server.cjs'), join(dir, 'pids')]
    stored = { name: 'pid', command: 'node', args, env: { MARK: 'one' } }
    spawned = 0
    started = Promise.resolve()
    relay = { cut: new AbortController(), handling: Promise.resolve() }
    readGate = null
    releaseRead = null
    readsStarted = 0
    trackedPid = 0
    prepareSawTrackedAlive = []
    processes = new SharedMcpProcesses({
      servers: async () => {
        readsStarted += 1
        const snapshot = new Map(stored ? [[ID, stored]] : [])
        const gate = readGate
        readGate = null
        if (gate) {
          await gate
        }
        return snapshot
      },
      prepare: async (server) => {
        spawned += 1
        if (trackedPid) {
          try {
            process.kill(trackedPid, 0)
            prepareSawTrackedAlive.push(true)
          } catch {
            prepareSawTrackedAlive.push(false)
          }
        }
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
    // Children exit asynchronously after close(); on Windows the temp dir stays locked until they do.
    await expect
      .poll(
        () => {
          try {
            rmSync(dir, { recursive: true, force: true })
            return true
          } catch {
            return false
          }
        },
        { timeout: 5_000 }
      )
      .toBe(true)
  })

  async function connect(): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
    const transport = new StreamableHTTPClientTransport(new URL(url))
    const client = new Client({ name: 'agent', version: '1' })
    await client.connect(transport)
    return { client, transport }
  }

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

  // Spawns three children with held reads; exceeds the default timeout on slow machines.
  it('does not let a stale reconcile stop the replacement for a newer edit', async () => {
    const a = await connect()
    await whoami(a.client)
    holdNextServersRead()
    const stale = processes.reconcile(dir)
    stored = { ...stored!, env: { MARK: 'two' } }
    await processes.reconcile(dir)
    const b = await connect()
    const second = await whoami(b.client)
    expect(second.mark).toBe('two')
    releaseRead!()
    await stale
    expect((await whoami(b.client)).pid).toBe(second.pid)
    await a.client.close().catch(() => {})
    await b.transport.terminateSession()
    await b.client.close()
    await stopped(second.pid)
  }, 30_000)

  // Waits on a real child spawn after a held read; exceeds the default timeout on slow machines.
  it('does not spawn a server removed while its initialize read was in flight', async () => {
    holdNextServersRead()
    const initialize = postInitialize()
    await expect.poll(() => readsStarted, POLL).toBe(1)
    stored = null
    await processes.reconcile(dir)
    releaseRead!()
    const response = await initialize
    expect(response.status).toBe(404)
    expect(spawned).toBe(0)
    expect(readPids()).toEqual([])
  }, 30_000)

  // Spawns three children and waits out a force-kill grace period; exceeds the default timeout.
  it.skipIf(process.platform === 'win32')(
    'keeps waiting for the previous exit and never prepares a superseded replacement',
    async () => {
      writeFileSync(join(dir, 'ignore-term.cjs'), IGNORE_TERM_SERVER)
      stored = {
        name: 'pid',
        command: 'node',
        args: [join(dir, 'ignore-term.cjs'), join(dir, 'pids')],
        env: { MARK: 'one' }
      }
      const a = await connect()
      const first = await whoami(a.client)
      trackedPid = first.pid
      let releasePrepare = (): void => {}
      started = new Promise((resolve) => {
        releasePrepare = resolve
      })
      stored = { ...stored, env: { MARK: 'two' } }
      // This request's decision stops the first child and queues its replacement behind its exit.
      await expect(whoami(a.client)).rejects.toThrow()
      stored = { ...stored, env: { MARK: 'three' } }
      const bConnect = connect()
      const cConnect = connect()
      releasePrepare()
      await expect.poll(() => spawned >= 2, POLL).toBe(true)
      expect(prepareSawTrackedAlive[0]).toBe(false)
      const [b, c] = await Promise.all([bConnect, cConnect])
      expect((await whoami(c.client)).mark).toBe('three')
      await stopped(first.pid)
      await new Promise((resolve) => setImmediate(resolve))
      expect(spawned).toBe(2)
      await b.client.close()
      await c.client.close()
    },
    30_000
  )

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
