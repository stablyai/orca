import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { AcpScriptedAgent, deferred } from '../process/testing/acp-scripted-agent.test-support'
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
})
