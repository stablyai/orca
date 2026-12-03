import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { deliverAntigravityInstructions } from '../launch/acp-instructions'
import { AcpScriptedAgent, deferred } from '../process/testing/acp-scripted-agent.test-support'
import { AcpSharedServerPool, closeAdapterWithSharedServers } from './acp-shared-server-pool'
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

const dirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('AcpSharedServerPool wire ordering and retirement lifecycle', () => {
  it('preserves wire order on single-chunk steering, paused creates, UTF-8 budget, rejected-open retries, and mid-resume transport loss', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-wire-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    const closedIds: string[] = []
    let failStaleCloseCount = 2
    let nextSession = 1
    let heldResume = false
    const promptFrames: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0][] = []

    const pool = new AcpSharedServerPool({
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 46_000 + spawned.length)
        entry.agent.on('initialize', (req) =>
          entry.agent.reply(req, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        entry.agent.on('session/new', (req) =>
          entry.agent.reply(req, { sessionId: `w-${nextSession++}` })
        )
        entry.agent.on('session/resume', (req) => {
          if (readSessionId(req.params) === 'mid-resume') {
            heldResume = true
            return
          }
          entry.agent.reply(req, {})
        })
        entry.agent.on('session/prompt', (req) => {
          promptFrames.push(req)
        })
        entry.agent.on('session/close', (req) => {
          const sid = readSessionId(req.params)
          closedIds.push(sid)
          if (sid === 'stale-refused' && failStaleCloseCount > 0) {
            failStaleCloseCount -= 1
            entry.agent.fail(req, -32000, 'busy')
            return
          }
          entry.agent.reply(req, {})
        })
        spawned.push(entry)
        return entry.process
      }
    })
    const open = (options: Parameters<AcpSharedServerPool['open']>[0]['options'] = {}) =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        version: '1.5.22',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        options
      })

    // 1. Single stdout chunk carrying m1 end_turn + m2 session/update must deliver end_turn first.
    const steerLease = await open({ concurrentPrompts: true })
    const steerSession = await steerLease.start({ cwd: home, mcpServers: [] })
    const wireOrder: string[] = []
    steerLease.subscribe((ev) => {
      if (
        ev.kind === 'known' &&
        ev.notification.update.sessionUpdate === 'agent_message_chunk' &&
        ev.notification.update.content.type === 'text'
      ) {
        wireOrder.push(`chunk:${ev.notification.update.content.text}`)
      }
    })
    const p1 = steerLease.prompt([{ type: 'text', text: 'm1' }], undefined, () =>
      wireOrder.push('end_turn:m1')
    )
    const p2 = steerLease.prompt([{ type: 'text', text: 'm2' }], undefined, () =>
      wireOrder.push('end_turn:m2')
    )
    await vi.waitFor(() => expect(promptFrames).toHaveLength(2))
    const combinedChunk =
      `${JSON.stringify({ jsonrpc: '2.0', id: promptFrames[0]!.id, result: { stopReason: 'end_turn' } })}\n` +
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: steerSession.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'from-m2' }
          }
        }
      })}\n`
    spawned[0]!.agent.stdout.write(combinedChunk)
    await p1
    spawned[0]!.agent.reply(promptFrames[1]!, { stopReason: 'end_turn' })
    await p2
    expect(wireOrder).toEqual(['end_turn:m1', 'chunk:from-m2', 'end_turn:m2'])
    expect(await steerLease.close()).toBe(true)

    // 2. Paused session/new reply records sessionId immediately so close() still sends session/close.
    const pausedLease = await open()
    pausedLease.pauseReading()
    const pausedStart = pausedLease.start({ cwd: home, mcpServers: [] }).catch(() => undefined)
    await vi.waitFor(() => expect(nextSession).toBe(3))
    expect(await pausedLease.close()).toBe(true)
    await pausedStart
    expect(closedIds).toContain('w-2')

    // 3. Rejected resume whose first session/close fails stays tracked and is retried by lease.close().
    const retryLease = await open()
    await expect(
      retryLease.start(
        { cwd: home, mcpServers: [], sessionId: 'stale-refused', preferResume: true },
        () => {
          throw new Error('stale')
        }
      )
    ).rejects.toThrow('stale')
    const fresh = await retryLease.start({ cwd: home, mcpServers: [] })
    expect(await retryLease.close()).toBe(false)
    expect(closedIds).toContain(fresh.sessionId)
    expect(await retryLease.close()).toBe(true)
    expect(closedIds.filter((id) => id === 'stale-refused')).toHaveLength(3)

    // 4. UTF-8 multi-byte accounting enforces 4 MiB byte cap even when UTF-16 .length is < 4M.
    let utf8Overflow: Error | undefined
    const utf8Lease = await open({
      onClose: (err) => {
        utf8Overflow = err
      }
    })
    const utf8Session = await utf8Lease.start({ cwd: home, mcpServers: [] })
    utf8Lease.pauseReading()
    const emojiChunk = '😀'.repeat(400_000) // 800k UTF-16 code units, 1.6 MB UTF-8 bytes
    for (let i = 0; i < 3; i += 1) {
      spawned[0]!.agent.notify('session/update', {
        sessionId: utf8Session.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: emojiChunk }
        }
      })
    }
    await vi.waitFor(() => expect(utf8Overflow?.message).toMatch(/paused notification buffer/))
    expect(await utf8Lease.close()).toBe(true)

    // 5. Transport loss mid-session/resume keeps close() unproven while root is live.
    const resumeLease = await open()
    const resumeStart = resumeLease
      .start({ cwd: home, mcpServers: [], sessionId: 'mid-resume', preferResume: true })
      .catch(() => undefined)
    await vi.waitFor(() => expect(heldResume).toBe(true))
    const stuck = deferred<{ root: 'live'; tree: null }>()
    const realClose = spawned[0]!.process.close
    spawned[0]!.process.close = () => stuck.promise
    spawned[0]!.process.child.stderr.emit('error', new Error('pipe-cut'))
    await resumeStart
    expect(await resumeLease.close()).toBe(false)
    spawned[0]!.process.close = realClose
    stuck.resolve({ root: 'live', tree: null })
    spawned[0]!.crash(0)
    expect(await resumeLease.close()).toBe(true)
    await pool.closeAll()
  })

  it('aborts retired waits, wakes on failed retirement, auto-releases cleaned orphans, and clears adapter closeAll after root exit', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-r4-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    let heldCreate: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null
    let failInitOnce = false

    const pool = new AcpSharedServerPool({
      idleStopMs: 25,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 47_000 + spawned.length)
        entry.agent.on('initialize', (req) => {
          if (failInitOnce) {
            failInitOnce = false
            entry.agent.fail(req, -32000, 'init-failed')
            return
          }
          entry.agent.reply(req, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        })
        entry.agent.on('session/new', (req) => {
          heldCreate = req
        })
        entry.agent.on('session/close', (req) => entry.agent.reply(req, {}))
        spawned.push(entry)
        return entry.process
      }
    })
    const open = (signal?: AbortSignal) =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        version: '1.5.22',
        launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
        signal,
        options: {}
      })

    // 1. Aborting an open waiting on a retired server rejects promptly, and failed retirement wakes waiters.
    const active = await open()
    const failingInit = await open()
    failInitOnce = true
    await expect(failingInit.initialize()).rejects.toThrow(/init-failed/)
    expect(await failingInit.close()).toBe(true)
    const abortCtrl = new AbortController()
    const abortedOpen = open(abortCtrl.signal)
    abortCtrl.abort()
    await expect(abortedOpen).rejects.toThrow(/aborted/)

    // Make server refuse exit so releasing the last lease fails retirement and wakes waiting opener.
    const realClose = spawned[0]!.process.close
    spawned[0]!.process.close = async () => ({ root: 'live', tree: null })
    const waitingOpen = open()
    expect(await active.close()).toBe(true)
    await expect(waitingOpen).rejects.toThrow(/did not exit/)
    spawned[0]!.process.close = realClose
    spawned[0]!.crash(0)

    // 2. Detached lease whose late session/new reply auto-closes its orphan auto-releases and triggers idle stop.
    const orphanLease = await open()
    expect(spawned).toHaveLength(2)
    const orphanStart = orphanLease.start({ cwd: home, mcpServers: [] }).catch(() => undefined)
    await vi.waitFor(() => expect(heldCreate).not.toBeNull())
    orphanLease.handleServerLost(new Error('detached-overflow'))
    await orphanStart
    spawned[1]!.agent.reply(heldCreate!, { sessionId: 'auto-orphan-1' })
    await vi.waitFor(() => expect(spawned[1]!.process.rootVerdict).toBe('exited'))
    await pool.closeAll()

    // 3. closeAdapterWithSharedServers clears unproven-child errors once shared root exits, without masking task failures.
    const sessions = new Map<string, object>([['chat-1', {}]])
    const children = {
      endings: { clear: () => undefined },
      sessions,
      starts: { failedSessionIds: () => [] },
      closeAll: async (tasks: (Promise<boolean | void> | undefined)[]) => {
        await Promise.allSettled(tasks)
        throw new Error('an ACP agent child could not be proven stopped')
      }
    }
    await expect(
      closeAdapterWithSharedServers(children, [Promise.resolve(true)], {
        closeAll: async () => {
          sessions.clear()
          return true
        }
      })
    ).resolves.toBeUndefined()
    await expect(
      closeAdapterWithSharedServers(children, [Promise.resolve(false)], {
        closeAll: async () => true
      })
    ).rejects.toThrow(/could not be proven stopped/)

    // 4. Visuals scratch note explicitly explains ORCA_CHAT_SCRATCH_DIR is unset on shared servers.
    const visualsMeta = deliverAntigravityInstructions.resumeVisualsMeta?.('/tmp/scratch-r4')
    expect(JSON.stringify(visualsMeta)).toContain('ORCA_CHAT_SCRATCH_DIR')
    expect(JSON.stringify(visualsMeta)).toContain('unset')
    expect(JSON.stringify(visualsMeta)).toContain('/tmp/scratch-r4')
  })
})
