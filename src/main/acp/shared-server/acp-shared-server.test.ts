import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { KIMI_ACP_DIALECT } from '../acp-dialects/kimi-dialect'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { deliverAntigravityInstructions } from '../launch/acp-instructions'
import { AcpLaunchGate } from '../launch/acp-launch-gate'
import { AcpScriptedAgent, deferred } from '../process/testing/acp-scripted-agent.test-support'
import { acpSharedServerSpec } from './acp-shared-server-key'
import { MAX_PAUSED_QUEUE_BYTES } from './acp-shared-server-lease-state'
import { AcpSharedServerPool } from './acp-shared-server-pool'
import type { AcpSharedServerProcess } from './acp-shared-server-types'

type ScriptedServer = {
  launch: ProviderProcessLaunch
  agent: AcpScriptedAgent
  process: AcpSharedServerProcess
  crash: (code?: number) => void
}

function createScriptedProcess(launch: ProviderProcessLaunch, pid: number): ScriptedServer {
  const agent = new AcpScriptedAgent()
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdout: agent.stdout,
    stdin: agent.stdin,
    stderr: new PassThrough()
  })
  const exitListeners = new Set<(exit: ProviderProcessExit) => void>()
  let rootVerdict: 'live' | 'exited' = 'live'
  let exitStatus: ProviderProcessExit | null = null
  const emitExit = (exit: ProviderProcessExit): void => {
    if (rootVerdict === 'exited') {
      return
    }
    rootVerdict = 'exited'
    exitStatus = exit
    agent.close()
    for (const listener of exitListeners) {
      listener(exit)
    }
  }
  const process: AcpSharedServerProcess = {
    child,
    get rootVerdict() {
      return rootVerdict
    },
    spawnAbsence: null,
    get lastCloseResult() {
      return rootVerdict === 'exited' ? { root: 'exited' as const, tree: 'exited' as const } : null
    },
    get exitStatus() {
      return exitStatus
    },
    stderrTail: () => '',
    onExit: (listener) => {
      if (exitStatus) {
        listener(exitStatus)
        return
      }
      exitListeners.add(listener)
    },
    close: async () => {
      emitExit({ code: 0, signal: null, processless: false })
      return { root: 'exited', tree: 'exited' }
    }
  }
  return {
    launch,
    agent,
    process,
    crash: (code = 1) => emitExit({ code, signal: null, processless: false })
  }
}

function readSessionId(params: unknown): string {
  if (
    typeof params === 'object' &&
    params !== null &&
    'sessionId' in params &&
    typeof params.sessionId === 'string'
  ) {
    return params.sessionId
  }
  throw new Error('Expected sessionId in ACP frame params')
}

function installDefaultAcpHandlers(agent: AcpScriptedAgent): {
  inits: number
  closedSessions: string[]
  cancelledSessions: string[]
  promptGates: Map<string, ReturnType<typeof deferred<void>>>
} {
  let nextSession = 0
  const closedSessions: string[] = []
  const cancelledSessions: string[] = []
  const state = {
    inits: 0,
    closedSessions,
    cancelledSessions,
    promptGates: new Map<string, ReturnType<typeof deferred<void>>>()
  }
  agent.on('initialize', (frame) => {
    state.inits += 1
    agent.reply(frame, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} } }
    })
  })
  agent.on('session/new', (frame) => {
    nextSession += 1
    const sessionId = `agy-session-${nextSession}`
    // Emit an early update right before/with the reply to exercise routing + buffering.
    agent.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'available_commands_update', availableCommands: [] }
    })
    agent.reply(frame, { sessionId })
  })
  agent.on('session/prompt', (frame) => {
    const sid = readSessionId(frame.params)
    const gate = deferred<void>()
    state.promptGates.set(sid, gate)
    void gate.promise.then(() => {
      const stopReason = state.cancelledSessions.includes(sid) ? 'cancelled' : 'end_turn'
      agent.reply(frame, { stopReason })
    })
  })
  agent.on('session/cancel', (frame) => {
    const sid = readSessionId(frame.params)
    state.cancelledSessions.push(sid)
    state.promptGates.get(sid)?.resolve()
  })
  agent.on('session/close', (frame) => {
    const sid = readSessionId(frame.params)
    state.closedSessions.push(sid)
    agent.reply(frame, {})
  })
  return state
}

const dirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('AcpSharedServerPool', () => {
  it('multiplexes concurrent sessions onto one process with isolated routing, cancel, close, and stripped per-chat env', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    let handlers!: ReturnType<typeof installDefaultAcpHandlers>
    const pool = new AcpSharedServerPool({
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 40_000 + spawned.length)
        handlers = installDefaultAcpHandlers(entry.agent)
        spawned.push(entry)
        return entry.process
      }
    })

    const base = {
      agent: 'antigravity',
      dataDirectory: home,
      version: '1.5.22',
      accountKey: 'acct-1'
    }
    const lease1 = await pool.open({
      ...base,
      launch: {
        command: 'agy',
        args: ['acp', '--dangerously-skip-permissions'],
        cwd: join(home, 'wt-1'),
        env: {
          HOME: home,
          [ORCA_AGENT_SESSION_ID_ENV]: 'chat-1',
          [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: 'tok-1'
        }
      },
      options: { concurrentPrompts: true }
    })
    const lease2 = await pool.open({
      ...base,
      launch: {
        command: 'agy',
        args: ['acp', '--dangerously-skip-permissions'],
        cwd: join(home, 'wt-2'),
        env: {
          HOME: home,
          [ORCA_AGENT_SESSION_ID_ENV]: 'chat-2',
          [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: 'tok-2'
        }
      },
      options: { concurrentPrompts: true }
    })

    // Only ONE underlying server process spawned; per-chat identity env stripped and cwd pinned to home.
    expect(spawned).toHaveLength(1)
    expect(lease1.pid).toBe(lease2.pid)
    expect(spawned[0]!.launch.cwd).toBe(home)
    expect(spawned[0]!.launch.env).not.toHaveProperty(ORCA_AGENT_SESSION_ID_ENV)
    expect(spawned[0]!.launch.env).not.toHaveProperty(ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV)

    const seen1: string[] = []
    const seen2: string[] = []
    lease1.subscribe((ev) => {
      if (ev.kind === 'known') {
        seen1.push(ev.notification.update.sessionUpdate)
      }
    })
    lease2.subscribe((ev) => {
      if (ev.kind === 'known') {
        seen2.push(ev.notification.update.sessionUpdate)
      }
    })

    const [s1, s2] = await Promise.all([
      lease1.start({ cwd: join(home, 'wt-1'), mcpServers: [] }),
      lease2.start({ cwd: join(home, 'wt-2'), mcpServers: [] })
    ])
    expect(handlers.inits).toBe(1)
    expect(s1.sessionId).toBe('agy-session-1')
    expect(s2.sessionId).toBe('agy-session-2')
    // Early buffered available_commands_update reached each lease cleanly.
    expect(seen1).toEqual(['available_commands_update'])
    expect(seen2).toEqual(['available_commands_update'])

    // Session-scoped notifications never cross-deliver between leases.
    spawned[0]!.agent.notify('session/update', {
      sessionId: s1.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'for-1' } }
    })
    spawned[0]!.agent.notify('session/update', {
      sessionId: s2.sessionId,
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'for-2' } }
    })
    await vi.waitFor(() => {
      expect(seen1).toContain('agent_message_chunk')
      expect(seen2).toContain('agent_thought_chunk')
    })
    expect(seen1).not.toContain('agent_thought_chunk')
    expect(seen2).not.toContain('agent_message_chunk')

    // Cancelling lease2 does not cancel lease1's in-flight prompt.
    const p1 = lease1.prompt([{ type: 'text', text: 'turn 1' }])
    const p2 = lease2.prompt([{ type: 'text', text: 'turn 2' }])
    await vi.waitFor(() => {
      expect(handlers.promptGates.has(s1.sessionId)).toBe(true)
      expect(handlers.promptGates.has(s2.sessionId)).toBe(true)
    })
    await lease2.cancel()
    expect((await p2).stopReason).toBe('cancelled')
    handlers.promptGates.get(s1.sessionId)!.resolve()
    expect((await p1).stopReason).toBe('end_turn')

    // Closing lease2 sends session/close for s2 only; the shared server and lease1 stay alive.
    expect(await lease2.close()).toBe(true)
    expect(handlers.closedSessions).toEqual([s2.sessionId])
    expect(spawned[0]!.process.rootVerdict).toBe('live')
    expect(lease1.closed).toBe(false)

    await lease1.close()
    await pool.closeAll()
    expect(spawned[0]!.process.rootVerdict).toBe('exited')
  })

  it('separates pools by permission flags and accountKey, and stops idle servers on launchGate.run', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-gate-'))
    dirs.push(home)
    const gate = new AcpLaunchGate('Antigravity')
    const spawned: ScriptedServer[] = []
    const pool = new AcpSharedServerPool({
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 41_000 + spawned.length)
        installDefaultAcpHandlers(entry.agent)
        spawned.push(entry)
        return entry.process
      }
    })

    const common = {
      agent: 'antigravity',
      dataDirectory: home,
      launchGate: gate,
      version: '1.5.22',
      options: {}
    }
    const fullAccess = await pool.open({
      ...common,
      accountKey: 'acct-1',
      launch: {
        command: 'agy',
        args: ['acp', '--dangerously-skip-permissions'],
        cwd: home,
        env: { HOME: home }
      }
    })
    const askMode = await pool.open({
      ...common,
      accountKey: 'acct-1',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } }
    })
    const otherAccount = await pool.open({
      ...common,
      accountKey: 'acct-2',
      launch: {
        command: 'agy',
        args: ['acp', '--dangerously-skip-permissions'],
        cwd: home,
        env: { HOME: home }
      }
    })
    expect(spawned).toHaveLength(3)

    // Close all leases so all 3 servers are idle, then run an account switch on the launchGate.
    await Promise.all([fullAccess.close(), askMode.close(), otherAccount.close()])
    expect(spawned.every((s) => s.process.rootVerdict === 'live')).toBe(true)

    await gate.run(
      async () => {},
      async () => {
        expect(spawned.every((s) => s.process.rootVerdict === 'exited')).toBe(true)
      }
    )
  })

  it('fans out unexpected server crash to every active lease', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-crash-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    const pool = new AcpSharedServerPool({
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 42_000 + spawned.length)
        installDefaultAcpHandlers(entry.agent)
        spawned.push(entry)
        return entry.process
      }
    })
    const exited: boolean[] = []
    const open = () =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        version: '1.5.22',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options: { onExit: (_err, ctx) => exited.push(ctx.expected) }
      })
    const l1 = await open()
    const l2 = await open()
    expect(spawned).toHaveLength(1)

    spawned[0]!.crash(1)
    await vi.waitFor(() => {
      expect(exited).toEqual([false, false])
    })
    expect(l1.exited).toBe(true)
    expect(l2.exited).toBe(true)
  })

  it('keeps server keys stable across --gemini-dir mtime updates, stripped permission flags, and NO_PROXY variance', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-key-'))
    dirs.push(home)
    const geminiDir = join(home, 'managed-gemini')
    await mkdir(geminiDir, { recursive: true })
    const baseLaunch: ProviderProcessLaunch = {
      command: 'agy',
      args: ['acp', '--gemini-dir', geminiDir],
      cwd: home,
      env: { HOME: home }
    }

    const first = await acpSharedServerSpec({
      launch: baseLaunch,
      stripArgs: ['--dangerously-skip-permissions'],
      sharedToolProvider: 'antigravity',
      version: '1.5.22'
    })
    // Simulate GEMINI.md sync changing the directory mtime.
    await writeFile(join(geminiDir, 'GEMINI.md'), '# updated rules')
    await utimes(geminiDir, new Date(1_700_000_000_000), new Date(1_700_000_010_000))

    const second = await acpSharedServerSpec({
      launch: {
        ...baseLaunch,
        args: ['acp', '--dangerously-skip-permissions', '--gemini-dir', geminiDir],
        env: { HOME: home, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' }
      },
      stripArgs: ['--dangerously-skip-permissions'],
      sharedToolProvider: 'antigravity',
      version: '1.5.22'
    })

    expect(second.key).toBe(first.key)
    expect(second.launch.args).toEqual(['acp', '--gemini-dir', geminiDir])
    expect(second.launch.env?.[ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV]).toBe('antigravity')

    // Relative --log-file paths resolve against the chat's workspace cwd, not the shared server's $HOME.
    const worktree = join(home, 'wt-1')
    const logged = await acpSharedServerSpec({
      launch: {
        command: 'agy',
        args: ['acp', '--log-file', './review.log', '--log-file=sub/out.log'],
        cwd: worktree,
        env: { HOME: home }
      },
      version: '1.5.22'
    })
    expect(logged.launch.args).toEqual([
      'acp',
      '--log-file',
      resolve(worktree, './review.log'),
      `--log-file=${resolve(worktree, 'sub/out.log')}`
    ])
    expect(deliverAntigravityInstructions.resumeVisualsMeta?.('/tmp/scratch-1')).toEqual({
      antigravity: {
        systemPrompt: {
          append: expect.stringContaining('/tmp/scratch-1')
        }
      }
    })
  })

  it('isolates per-lease pauseReading, rejected resume fallback, refused session/close retry, and solo server retirement', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-invariants-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    let closeRejectOnce = true
    const closedIds: string[] = []
    let nextSession = 1

    const pool = new AcpSharedServerPool({
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 43_000 + spawned.length)
        entry.agent.on('initialize', (req) =>
          entry.agent.reply(req, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        entry.agent.on('session/new', (req) =>
          entry.agent.reply(req, { sessionId: `sess-${nextSession++}` })
        )
        entry.agent.on('session/resume', (req) => entry.agent.reply(req, {}))
        entry.agent.on('session/close', (req) => {
          const sid = readSessionId(req.params)
          if (sid) {
            closedIds.push(sid)
          }
          if (closeRejectOnce && sid === 'sess-1') {
            closeRejectOnce = false
            entry.agent.fail(req, -32000, 'busy')
            return
          }
          entry.agent.reply(req, {})
        })
        spawned.push(entry)
        return entry.process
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

    const lease1 = await open()
    const lease2 = await open()

    // Rejected resume in `received` must unbind, send session/close, and allow fallback session/new.
    await expect(
      lease1.start(
        { cwd: home, mcpServers: [], sessionId: 'stale-sess', preferResume: true },
        () => {
          throw new Error('stale-model-list')
        }
      )
    ).rejects.toThrow('stale-model-list')
    await vi.waitFor(() => expect(closedIds).toContain('stale-sess'))
    const started1 = await lease1.start({ cwd: home, mcpServers: [] })
    expect(started1.sessionId).toBe('sess-1')
    const started2 = await lease2.start({ cwd: home, mcpServers: [] })
    expect(started2.sessionId).toBe('sess-2')

    // Pausing lease1 buffers lease1's updates while lease2 continues receiving immediately.
    const updates1: string[] = []
    const updates2: string[] = []
    lease1.subscribe((e) => {
      if (e.kind === 'known' && e.notification.update.sessionUpdate === 'agent_message_chunk') {
        updates1.push(e.notification.update.content.type)
      }
    })
    lease2.subscribe((e) => {
      if (e.kind === 'known' && e.notification.update.sessionUpdate === 'agent_message_chunk') {
        updates2.push(e.notification.update.content.type)
      }
    })
    lease1.pauseReading()
    spawned[0]!.agent.notify('session/update', {
      sessionId: started1.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a' } }
    })
    spawned[0]!.agent.notify('session/update', {
      sessionId: started2.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'b' } }
    })
    await vi.waitFor(() => expect(updates2).toEqual(['text']))
    expect(updates1).toEqual([])
    lease1.resumeReading()
    expect(updates1).toEqual(['text'])

    // Refused session/close drains S0 without claiming proven exit while sibling lease2 keeps S0
    // live, and still lets a new open launch S1; closing lease2 then stops drained S0 immediately.
    expect(await lease1.close()).toBe(false)
    expect(spawned[0]!.process.rootVerdict).toBe('live')
    expect(lease2.closed).toBe(false)

    const replacement = await open()
    expect(spawned).toHaveLength(2)
    expect(await lease2.close()).toBe(true)
    await vi.waitFor(() => expect(spawned[0]!.process.rootVerdict).toBe('exited'))
    expect(await replacement.close()).toBe(true)
    await pool.closeAll()
  })

  it('orders paused prompt end_turn after queued updates, isolates paused buffer overflow, and rejects conflicting sessionId binds', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-pause-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    const closedIds: string[] = []
    let nextSession = 1
    let pendingPrompt: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null

    const pool = new AcpSharedServerPool({
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 44_000 + spawned.length)
        entry.agent.on('initialize', (req) =>
          entry.agent.reply(req, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        entry.agent.on('session/new', (req) =>
          entry.agent.reply(req, { sessionId: `s-${nextSession++}` })
        )
        entry.agent.on('session/resume', (req) => entry.agent.reply(req, {}))
        entry.agent.on('session/prompt', (req) => {
          pendingPrompt = req
        })
        entry.agent.on('session/close', (req) => {
          const sid = readSessionId(req.params)
          if (sid) {
            closedIds.push(sid)
          }
          entry.agent.reply(req, {})
        })
        spawned.push(entry)
        return entry.process
      }
    })
    const open = (onClose?: (err: Error) => void) =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        version: '1.5.22',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options: onClose ? { onClose } : {}
      })

    const l1 = await open()
    const l2 = await open()
    const s1 = await l1.start({ cwd: home, mcpServers: [] })
    const s2 = await l2.start({ cwd: home, mcpServers: [] })

    // Conflicting bind by a third lease must fail without closing s1 or breaking l1's route.
    const l3 = await open()
    await expect(
      l3.start({ cwd: home, mcpServers: [], sessionId: s1.sessionId, preferResume: true })
    ).rejects.toThrow(/already bound/)
    expect(closedIds).not.toContain(s1.sessionId)
    expect(await l3.close()).toBe(true)

    // Paused l1 must keep session/prompt end_turn strictly after queued session/update chunks.
    const order: string[] = []
    l1.subscribe((e) => {
      if (e.kind === 'known' && e.notification.update.sessionUpdate === 'agent_message_chunk') {
        order.push('chunk')
      }
    })
    const promptDone = l1
      .prompt([{ type: 'text', text: 'hi' }], undefined, () => order.push('received-end_turn'))
      .then(() => order.push('resolved-end_turn'))
    await vi.waitFor(() => expect(pendingPrompt).not.toBeNull())

    l1.pauseReading()
    spawned[0]!.agent.notify('session/update', {
      sessionId: s1.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } }
    })
    spawned[0]!.agent.reply(pendingPrompt!, { stopReason: 'end_turn' })
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual([])
    l1.resumeReading()
    await promptDone
    expect(order).toEqual(['chunk', 'received-end_turn', 'resolved-end_turn'])

    // Overflowing paused buffer on l1 detaches only l1; sibling l2 stays healthy.
    let l1OverflowErr: Error | undefined
    const l1Over = await open((err) => {
      l1OverflowErr = err
    })
    const sOver = await l1Over.start({ cwd: home, mcpServers: [] })
    const l2Chunks: string[] = []
    l2.subscribe((e) => {
      if (
        e.kind === 'known' &&
        e.notification.update.sessionUpdate === 'agent_message_chunk' &&
        e.notification.update.content.type === 'text'
      ) {
        l2Chunks.push(e.notification.update.content.text)
      }
    })
    l1Over.pauseReading()
    const big = 'x'.repeat(Math.floor(MAX_PAUSED_QUEUE_BYTES / 4))
    for (let i = 0; i < 5; i += 1) {
      spawned[0]!.agent.notify('session/update', {
        sessionId: sOver.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: big } }
      })
    }
    await vi.waitFor(() => expect(l1OverflowErr?.message).toMatch(/paused notification buffer/))
    spawned[0]!.agent.notify('session/update', {
      sessionId: s2.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still-ok' } }
    })
    await vi.waitFor(() => expect(l2Chunks).toEqual(['still-ok']))

    await l1.close()
    await l2.close()
    await l1Over.close()
    await pool.closeAll()
  })

  it('guards retired/stopping servers across closeAll, frees abandoned session/new capacity, and retires on auth failure', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-lifecycle-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    let failAuth = true
    const heldCreates: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0][] = []

    let refuseOrphanCloseOnce = true
    const closedOrphans: string[] = []
    const pool = new AcpSharedServerPool({
      sessionCloseTimeoutMs: 10,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 45_000 + spawned.length)
        entry.agent.on('initialize', (req) =>
          entry.agent.reply(req, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            authMethods: [{ id: 'api-key', name: 'API Key' }]
          })
        )
        entry.agent.on('authenticate', (req) => {
          if (failAuth) {
            failAuth = false
            entry.agent.fail(req, -32000, 'auth-failed')
            return
          }
          entry.agent.reply(req, {})
        })
        entry.agent.on('session/new', (req) => {
          heldCreates.push(req)
        })
        entry.agent.on('session/close', (req) => {
          const sid = readSessionId(req.params)
          if (sid) {
            closedOrphans.push(sid)
          }
          if (refuseOrphanCloseOnce && sid === 'late-orphan-0') {
            refuseOrphanCloseOnce = false
            entry.agent.fail(req, -32000, 'busy')
            return
          }
          entry.agent.reply(req, {})
        })
        spawned.push(entry)
        return entry.process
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

    // Authenticate failure retires the server so the next open spawns a fresh server.
    const lAuth = await open()
    await expect(lAuth.authenticate('api-key')).rejects.toThrow(/auth-failed/)
    expect(await lAuth.close()).toBe(true)
    const lFresh = await open()
    expect(spawned).toHaveLength(2)
    expect(spawned[0]!.process.rootVerdict).toBe('exited')
    await expect(lFresh.authenticate('api-key')).resolves.toEqual({})

    // Abandoning 130 UNREPLIED session/new calls must free maxPendingRequests (128) immediately.
    // Open all 131 leases before batch 1's unproven close retires spawned[1] (while lFresh keeps it alive).
    const abandonedLeases: Awaited<ReturnType<typeof open>>[] = []
    for (let i = 0; i < 130; i += 1) {
      abandonedLeases.push(await open())
    }
    const lLive = await open()
    for (const [startIdx, target] of [
      [0, 65],
      [65, 130]
    ] as const) {
      const batch = abandonedLeases.slice(startIdx, target)
      const starts = batch.map((lease) =>
        lease.start({ cwd: home, mcpServers: [] }).catch(() => undefined)
      )
      await vi.waitFor(() => expect(heldCreates.length).toBe(target))
      const results = await Promise.all(batch.map((lease) => lease.close()))
      expect(results.every((ok) => ok === false)).toBe(true)
      await Promise.all(starts)
    }
    // Late reply to an abandoned create whose orphan session/close is refused keeps sessionId for retry.
    spawned[1]!.agent.reply(heldCreates[0]!, { sessionId: 'late-orphan-0' })
    await vi.waitFor(() => expect(closedOrphans).toContain('late-orphan-0'))
    expect(await abandonedLeases[0]!.close()).toBe(true)

    // A 131st call still succeeds (proving the 130 abandoned calls did not exhaust capacity).
    const startP = lLive.start({ cwd: home, mcpServers: [] })
    await vi.waitFor(() => expect(heldCreates.length).toBe(131))
    spawned[1]!.agent.reply(heldCreates[130]!, { sessionId: 'live-sess' })
    await startP
    const stuckClose = deferred<{ root: 'live'; tree: null }>()
    const realClose = spawned[1]!.process.close
    spawned[1]!.process.close = () => stuckClose.promise
    spawned[1]!.process.child.stderr.emit('error', new Error('transport-cut'))
    expect(spawned[1]!.process.rootVerdict).toBe('live')
    expect(await lLive.close()).toBe(false)
    spawned[1]!.process.close = realClose
    stuckClose.resolve({ root: 'live', tree: null })
    spawned[1]!.crash(0)
    expect(await lLive.close()).toBe(true)
    await lFresh.close()

    // closeAll marks the pool closed so subsequent open() rejects immediately.
    expect(await pool.closeAll()).toBe(true)
    await expect(open()).rejects.toThrow(/pool is closed/)
  })

  it('forwards busyObserver callbacks on lease prompts and clears immediately on lease cancel mid-retry', async () => {
    const busyMessage = 'Invalid request: another turn is already in progress'
    let answerHeld = (): void => {}
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-'))
    dirs.push(home)
    const pool = new AcpSharedServerPool({
      spawnProcess: (launch) => {
        const server = createScriptedProcess(launch, 49_000)
        let promptCalls = 0
        let heldRetry: Parameters<Parameters<typeof server.agent.on>[1]>[0] | null = null
        answerHeld = () => {
          if (heldRetry) {
            server.agent.reply(heldRetry, { stopReason: 'end_turn' })
          }
        }
        server.agent.on('initialize', (f) =>
          server.agent.reply(f, { protocolVersion: ACP_PROTOCOL_VERSION, agentCapabilities: {} })
        )
        server.agent.on('session/new', (f) => server.agent.reply(f, { sessionId: 'busy-sess' }))
        server.agent.on('session/close', (f) => server.agent.reply(f, {}))
        server.agent.on('session/prompt', (f) => {
          promptCalls += 1
          if (promptCalls === 1 || promptCalls === 3) {
            server.agent.fail(f, -32600, busyMessage, { code: 'turn.agent_busy' })
            return
          }
          heldRetry = f
          if (promptCalls === 2) {
            const content = { type: 'text', text: 'Working' }
            const update = { sessionUpdate: 'agent_thought_chunk', content }
            server.agent.notify('session/update', { sessionId: 'busy-sess', update })
          }
        })
        server.agent.on('session/cancel', () => {
          if (heldRetry) {
            server.agent.fail(heldRetry, -32600, busyMessage, { code: 'turn.agent_busy' })
            heldRetry = null
          }
        })
        return server.process
      }
    })

    const lease = await pool.open({
      launch: { command: 'kimi', args: ['acp'], cwd: home, env: {} },
      sessionId: 'chat-busy',
      agent: 'kimi',
      dataDirectory: home,
      options: {
        promptBusy: KIMI_ACP_DIALECT.promptBusy
      }
    })
    await lease.start({ cwd: home, mcpServers: [] })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const recoveredEvents: string[] = []
      const first = lease.prompt(
        [{ type: 'text', text: 'first' }],
        undefined,
        undefined,
        undefined,
        {
          onBusyWait: ({ attempt, delayMs }) => recoveredEvents.push(`wait:${attempt}:${delayMs}`),
          onBusyClear: () => recoveredEvents.push('clear')
        }
      )
      await vi.waitFor(() => expect(recoveredEvents).toEqual(['wait:1:1000']))
      await vi.advanceTimersByTimeAsync(1_000)
      // Output clears the wait while the accepted retry is still unanswered.
      await vi.waitFor(() => expect(recoveredEvents).toEqual(['wait:1:1000', 'clear']))
      answerHeld()
      await expect(first).resolves.toEqual({ stopReason: 'end_turn' })
      expect(recoveredEvents).toEqual(['wait:1:1000', 'clear'])

      const cancelledEvents: string[] = []
      const second = lease.prompt(
        [{ type: 'text', text: 'second' }],
        undefined,
        undefined,
        undefined,
        {
          onBusyWait: ({ attempt }) => cancelledEvents.push(`wait:${attempt}`),
          onBusyClear: () => cancelledEvents.push('clear')
        }
      )
      await vi.waitFor(() => expect(cancelledEvents).toEqual(['wait:1']))
      await vi.advanceTimersByTimeAsync(1_000)
      const cancelPromise = lease.cancel()
      // Cleared synchronously on cancel before the held retry rejects.
      expect(cancelledEvents).toEqual(['wait:1', 'clear'])
      await cancelPromise
      await expect(second).resolves.toEqual({ stopReason: 'cancelled' })
      expect(cancelledEvents).toEqual(['wait:1', 'clear'])
    } finally {
      vi.useRealTimers()
      await lease.close()
      await pool.closeAll()
    }
  })
})
