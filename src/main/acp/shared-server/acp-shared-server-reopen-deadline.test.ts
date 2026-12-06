import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it } from 'vitest'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { AcpSharedServerPool } from './acp-shared-server-pool'
import type { AcpSharedServerProcess } from './acp-shared-server-types'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

type Server = { agent: AcpScriptedAgent; process: AcpSharedServerProcess; stopped: boolean }

/** A shared server that never answers a reopen, as a wedged agent does; `answersClose: false`
 *  leaves its `session/close` unanswered too. */
function wedgedReopenServer(answersClose: boolean): Server {
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} } }
    })
  )
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 'new-session' }))
  agent.on('session/prompt', (frame) => agent.reply(frame, { stopReason: 'end_turn' }))
  if (answersClose) {
    agent.on('session/close', (frame) => agent.reply(frame, {}))
  }
  const child = Object.assign(new EventEmitter(), {
    pid: 44_000,
    stdout: agent.stdout,
    stdin: agent.stdin,
    stderr: new PassThrough()
  })
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  let exitStatus: ProviderProcessExit | null = null
  const server: Server = {
    agent,
    stopped: false,
    process: {
      child,
      get rootVerdict() {
        return exitStatus ? ('exited' as const) : ('live' as const)
      },
      spawnAbsence: null,
      get lastCloseResult() {
        return exitStatus ? { root: 'exited' as const, tree: 'exited' as const } : null
      },
      get exitStatus() {
        return exitStatus
      },
      stderrTail: () => '',
      onExit: (listener) => (exitStatus ? listener(exitStatus) : listeners.add(listener)),
      close: async () => {
        server.stopped = true
        exitStatus ??= { code: 0, signal: null, processless: false }
        agent.close()
        listeners.forEach((listener) => listener(exitStatus!))
        return { root: 'exited', tree: 'exited' }
      }
    }
  }
  return server
}

async function withPool(
  answersClose: boolean,
  run: (open: () => ReturnType<AcpSharedServerPool['open']>, spawned: Server[]) => Promise<void>
): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-reopen-'))
  dirs.push(home)
  const spawned: Server[] = []
  const pool = new AcpSharedServerPool({
    sessionCloseTimeoutMs: 50,
    spawnProcess: () => {
      const server = wedgedReopenServer(answersClose)
      spawned.push(server)
      return server.process
    }
  })
  const open = () =>
    pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      version: '1.5.22',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {}
    })
  try {
    await run(open, spawned)
  } finally {
    await pool.closeAll()
    spawned.forEach((server) => server.agent.close())
  }
}

/** Reopens a saved session the server never answers, under a 50ms deadline, and returns the
 *  reopen request after checking Orca withdrew exactly that request on the wire. */
async function timedOutReopen(
  lease: Awaited<ReturnType<AcpSharedServerPool['open']>>,
  server: Server,
  method: 'session/resume' | 'session/load' = 'session/resume'
) {
  const reopen = {
    sessionId: 'saved-session',
    resumePreference: method === 'session/load' ? ('load' as const) : ('resume' as const)
  }
  await expect(
    lease.start({ cwd: tmpdir(), mcpServers: [], ...reopen, reopenTimeoutMs: 50 })
  ).rejects.toMatchObject({ method, name: 'AcpRequestTimeoutError' })
  const request = server.agent.frames.find((frame) => frame.method === method)!
  expect(request.params).not.toHaveProperty('reopenTimeoutMs')
  const cancels = server.agent.frames.filter((frame) => frame.method === '$/cancel_request')
  expect(cancels.map((frame) => frame.params)).toEqual([{ requestId: request.id }])
  return request
}

it("bounds a saved session's reopen on a shared server and keeps its sibling usable", async () => {
  await withPool(true, async (open, spawned) => {
    const sibling = await open()
    await sibling.start({ cwd: tmpdir(), mcpServers: [] })
    const lease = await open()
    await timedOutReopen(lease, spawned[0]!)
    expect(await lease.close()).toBe(true)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.stopped).toBe(false)
    expect(sibling.closed).toBe(false)
  })
})

it('stops a solo shared server that answers neither the reopen nor its close, so the replacement opens on a new one', async () => {
  await withPool(false, async (open, spawned) => {
    const lease = await open()
    await timedOutReopen(lease, spawned[0]!)
    expect(await lease.close()).toBe(true)
    expect(spawned[0]!.stopped).toBe(true)
    const next = await open()
    expect(spawned).toHaveLength(2)
    expect((await next.start({ cwd: tmpdir(), mcpServers: [] })).sessionId).toBe('new-session')
  })
})

it.each(['session/resume', 'session/load'] as const)(
  'keeps the owner of a timed-out %s until its close is proven, while a live sibling continues and a new chat opens on a new server',
  async (method) => {
    await withPool(false, async (open, spawned) => {
      const sibling = await open()
      await sibling.start({ cwd: tmpdir(), mcpServers: [] })
      const lease = await open()
      const request = await timedOutReopen(lease, spawned[0]!, method)
      // The agent answers after the deadline: the start already failed, and nothing adopts it.
      spawned[0]!.agent.reply(request, {})

      // The unanswered close cannot prove the saved session ended, so the chat keeps its owner and
      // the server drains for the sibling instead of taking new chats.
      expect(await lease.close()).toBe(false)
      const closes = spawned[0]!.agent.frames.filter((frame) => frame.method === 'session/close')
      expect(closes.map((frame) => frame.params)).toEqual([{ sessionId: 'saved-session' }])
      expect(spawned[0]!.stopped).toBe(false)
      await expect(sibling.prompt([{ type: 'text', text: 'still here' }])).resolves.toMatchObject({
        stopReason: 'end_turn'
      })

      const fresh = await open()
      expect(spawned).toHaveLength(2)
      expect((await fresh.start({ cwd: tmpdir(), mcpServers: [] })).sessionId).toBe('new-session')
      expect(spawned[1]!.agent.frames.some((frame) => frame.method === method)).toBe(false)
    })
  }
)
