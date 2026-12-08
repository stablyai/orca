import { EventEmitter } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { deliverAntigravityInstructions } from '../launch/acp-instructions'
import { AcpScriptedAgent, deferred } from '../process/testing/acp-scripted-agent.test-support'
import { MAX_PAUSED_QUEUE_BYTES } from './acp-shared-server-lease-state'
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
    let failStaleCloseCount = 1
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

    // 3. Rejected resume whose first session/close fails stays tracked and is retried by lease.close()
    // without ever re-closing the already-closed fallback session.
    let closedFreshCount = 0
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
    spawned[0]!.agent.on('session/close', (req) => {
      const sid = readSessionId(req.params)
      closedIds.push(sid)
      if (sid === fresh.sessionId) {
        closedFreshCount += 1
        if (closedFreshCount > 1) {
          entryFailUnknown(spawned[0]!.agent, req)
          return
        }
      }
      if (sid === 'stale-refused' && failStaleCloseCount > 0) {
        failStaleCloseCount -= 1
        spawned[0]!.agent.fail(req, -32000, 'busy')
        return
      }
      spawned[0]!.agent.reply(req, {})
    })
    // While stale-refused is awaiting cleanup by retryLease, another lease cannot hijack/resume it.
    const rivalLease = await open()
    await expect(
      rivalLease.start({
        cwd: home,
        mcpServers: [],
        sessionId: 'stale-refused',
        preferResume: true
      })
    ).rejects.toThrow(/awaiting cleanup/)
    expect(await rivalLease.close()).toBe(true)
    expect(await retryLease.close()).toBe(true)
    expect(closedIds).toContain(fresh.sessionId)
    expect(closedFreshCount).toBe(1)
    expect(closedIds.filter((id) => id === 'stale-refused')).toHaveLength(2)

    // 4. UTF-8 multi-byte accounting enforces paused byte cap even when UTF-16 .length is below it.
    let utf8Overflow: Error | undefined
    const utf8Lease = await open({
      onClose: (err) => {
        utf8Overflow = err
      }
    })
    const utf8Session = await utf8Lease.start({ cwd: home, mcpServers: [] })
    utf8Lease.pauseReading()
    // 4 UTF-8 bytes vs 2 UTF-16 code units per emoji: 4 chunks exceed cap in UTF-8 while staying below cap in UTF-16.
    const emojiChunk = '😀'.repeat(Math.ceil((MAX_PAUSED_QUEUE_BYTES * 0.28) / 4))
    for (let i = 0; i < 4; i += 1) {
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

  it('recomputes binaryGeneration after retirement wait, isolates caller aborts, charges error data, tracks malformed creates, and stops retired roots with detached leases', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-r5-'))
    dirs.push(home)
    const binDir = join(home, 'bin')
    await mkdir(binDir, { recursive: true })
    const exe = join(binDir, 'agy')
    await writeFile(exe, '#!/bin/sh\nexit 0\n')
    await chmod(exe, 0o755)

    const spawned: ScriptedServer[] = []
    const closedIds: string[] = []
    let failInitOnce = false
    let holdCreate = false
    let returnMalformedCreate = false
    let refuseStickyCloseOnce = true
    let failStickyResume = false
    let heldCreateReq: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null
    let bigErrReq: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null
    let nextSess = 1

    const pool = new AcpSharedServerPool({
      sessionCloseTimeoutMs: 10,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 48_000 + spawned.length)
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
          if (holdCreate) {
            heldCreateReq = req
            return
          }
          if (returnMalformedCreate) {
            returnMalformedCreate = false
            entry.agent.reply(req, { sessionId: 'malformed-meta-sess', models: 'invalid' })
            return
          }
          entry.agent.reply(req, { sessionId: `r5-${nextSess++}` })
        })
        entry.agent.on('session/resume', (req) => {
          if (failStickyResume) {
            failStickyResume = false
            entry.agent.fail(req, -32002, 'not-found')
            return
          }
          entry.agent.reply(req, {})
        })
        entry.agent.on('session/list', (req) => {
          bigErrReq = req
        })
        entry.agent.on('session/close', (req) => {
          const sid = readSessionId(req.params)
          closedIds.push(sid)
          if (sid === 'sticky-sess' && refuseStickyCloseOnce) {
            refuseStickyCloseOnce = false
            entry.agent.fail(req, -32000, 'busy')
            return
          }
          entry.agent.reply(req, {})
        })
        spawned.push(entry)
        return entry.process
      }
    })
    const open = (
      extra: Partial<Parameters<AcpSharedServerPool['open']>[0]> = {}
    ): ReturnType<AcpSharedServerPool['open']> =>
      pool.open({
        agent: 'antigravity',
        dataDirectory: home,
        version: '1.5.22',
        launch: { command: exe, args: ['acp'], cwd: home, env: { HOME: home } },
        options: {},
        ...extra
      })

    // 1. Executable mtime change during retirement wait recomputes binaryGeneration so the next open reuses S2.
    const l1 = await open()
    const l2 = await open()
    failInitOnce = true
    await expect(l2.initialize()).rejects.toThrow(/init-failed/)
    expect(await l2.close()).toBe(true)
    // Why: open() checks closedBeforeSpawn once on loop entry and again right after its first spec
    // (with the old mtime) resolves, just before parking on S1. Touching the binary or closing l1
    // before that second check lets the stale-key open race S1's exit and spawn a third server.
    let parkedOpenChecks = 0
    const parked = open({
      closedBeforeSpawn: () => {
        parkedOpenChecks += 1
      }
    })
    await vi.waitFor(() => expect(parkedOpenChecks).toBeGreaterThanOrEqual(2))
    await utimes(exe, new Date(1_750_000_000_000), new Date(1_750_000_010_000))
    expect(await l1.close()).toBe(true)
    const s2Lease1 = await parked
    const s2Lease2 = await open()
    expect(spawned).toHaveLength(2)
    expect(s2Lease1.pid).toBe(s2Lease2.pid)

    // 2. Error.data on rejected settlements is charged against the 64 MiB pause buffer budget.
    let errDataOverflow: Error | undefined
    const errLease = await open({
      options: {
        onClose: (err) => {
          errDataOverflow = err
        }
      }
    })
    const errSession = await errLease.start({ cwd: home, mcpServers: [] })
    errLease.pauseReading()
    // Pre-fill just below MAX_PAUSED_QUEUE_BYTES so the Error.data payload tips the paused buffer over budget.
    const prefill = 'y'.repeat(Math.floor((MAX_PAUSED_QUEUE_BYTES - 4 * 1024 * 1024) / 3))
    for (let i = 0; i < 3; i += 1) {
      spawned[1]!.agent.notify('session/update', {
        sessionId: errSession.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: prefill }
        }
      })
    }
    const listCall = errLease.listSessions({}).catch(() => undefined)
    await vi.waitFor(() => expect(bigErrReq).not.toBeNull())
    spawned[1]!.agent.fail(bigErrReq!, -32603, 'huge-data', { dump: 'z'.repeat(6 * 1024 * 1024) })
    await listCall
    await vi.waitFor(() => expect(errDataOverflow?.message).toMatch(/paused notification buffer/))
    expect(await errLease.close()).toBe(true)

    // 3. Malformed session/new metadata still captures and closes the created sessionId.
    const malformedLease = await open()
    returnMalformedCreate = true
    await expect(malformedLease.start({ cwd: home, mcpServers: [] })).rejects.toThrow(
      /Invalid ACP response/
    )
    await vi.waitFor(() => expect(closedIds).toContain('malformed-meta-sess'))
    expect(await malformedLease.close()).toBe(true)

    // 4. Refused same-ID resume retry does not drop an earlier failed-close tracking entry.
    const stickyLease = await open()
    await expect(
      stickyLease.start(
        { cwd: home, mcpServers: [], sessionId: 'sticky-sess', preferResume: true },
        () => {
          throw new Error('reject-once')
        }
      )
    ).rejects.toThrow('reject-once')
    await vi.waitFor(() => expect(closedIds).toContain('sticky-sess'))
    failStickyResume = true
    await expect(
      stickyLease.start({ cwd: home, mcpServers: [], sessionId: 'sticky-sess', preferResume: true })
    ).rejects.toThrow(/not-found/)
    expect(await stickyLease.close()).toBe(true)
    expect(closedIds.filter((id) => id === 'sticky-sess')).toHaveLength(2)

    // 5. Transport loss before session/new reply keeps close() unproven while root is live.
    const lostCreateLease = await open()
    holdCreate = true
    const lostStart = lostCreateLease.start({ cwd: home, mcpServers: [] }).catch(() => undefined)
    await vi.waitFor(() => expect(heldCreateReq).not.toBeNull())
    const stuckClose = deferred<{ root: 'live'; tree: null }>()
    const realS2Close = spawned[1]!.process.close
    spawned[1]!.process.close = () => stuckClose.promise
    spawned[1]!.process.child.stderr.emit('error', new Error('pre-reply-pipe-cut'))
    await lostStart
    expect(await lostCreateLease.close()).toBe(false)
    // Failed stop with dead/detached lease must not park a same-key opener forever.
    spawned[1]!.process.close = async () => ({ root: 'live', tree: null })
    stuckClose.resolve({ root: 'live', tree: null })
    await expect(open()).rejects.toThrow(/did not exit/)
    spawned[1]!.process.close = realS2Close
    spawned[1]!.crash(0)
    expect(await lostCreateLease.close()).toBe(true)
    await Promise.all([s2Lease1.close(), s2Lease2.close()])

    // 6. Aborting caller #1 while both opens are in flight never aborts healthy caller #2.
    const ac1 = new AbortController()
    const ac2 = new AbortController()
    const cwdGate = deferred<string>()
    const p1 = open({
      signal: ac1.signal,
      resolveCwd: () => cwdGate.promise
    })
    const p2 = open({
      signal: ac2.signal,
      resolveCwd: () => cwdGate.promise
    })
    ac1.abort()
    cwdGate.resolve(home)
    const [r1, r2] = await Promise.allSettled([p1, p2])
    expect(r1.status).toBe('rejected')
    expect(r2.status).toBe('fulfilled')
    if (r2.status === 'fulfilled') {
      await r2.value.close()
    }

    // 7. 256 detached leases with unanswered session/new creates retire and immediately stop the root.
    const s3 = spawned[2]!
    let s3HeldCreates = 0
    s3.agent.on('session/new', () => {
      s3HeldCreates += 1
    })
    const starts: Promise<unknown>[] = []
    for (const target of [64, 128, 192, 256]) {
      const batch: Awaited<ReturnType<typeof open>>[] = []
      while (starts.length < target) {
        const temp = await open()
        batch.push(temp)
        starts.push(temp.start({ cwd: home, mcpServers: [] }).catch(() => undefined))
      }
      await vi.waitFor(() => expect(s3HeldCreates).toBe(target))
      for (const temp of batch) {
        temp.handleServerLost(new Error('detached-unanswered'))
      }
    }
    await Promise.all(starts)
    await vi.waitFor(() => expect(s3.process.rootVerdict).toBe('exited'))
    await pool.closeAll()
  })

  it('guards delayed close acks by generation, clears local pre-wire rejects, retires on unrecoverable create, and blocks rival close', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-shared-acp-r6-'))
    dirs.push(home)
    const spawned: ScriptedServer[] = []
    const closedIds: string[] = []
    let heldGenClose: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null
    let heldLateEmpty: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0] | null = null
    let nextCreateMode:
      | 'normal'
      | 'empty-invalid'
      | 'empty-sid'
      | 'hold-late-empty'
      | 'steal-malformed' = 'normal'
    let nextSess = 1
    const heldListReqs: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0][] = []

    const pool = new AcpSharedServerPool({
      sessionCloseTimeoutMs: 20,
      spawnProcess: (launch) => {
        const entry = createScriptedProcess(launch, 49_000 + spawned.length)
        entry.agent.on('initialize', (req) =>
          entry.agent.reply(req, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        entry.agent.on('session/new', (req) => {
          if (nextCreateMode === 'empty-invalid') {
            nextCreateMode = 'normal'
            entry.agent.reply(req, {})
            return
          }
          if (nextCreateMode === 'empty-sid') {
            nextCreateMode = 'normal'
            entry.agent.reply(req, { sessionId: '' })
            return
          }
          if (nextCreateMode === 'hold-late-empty') {
            nextCreateMode = 'normal'
            heldLateEmpty = req
            return
          }
          if (nextCreateMode === 'steal-malformed') {
            nextCreateMode = 'normal'
            entry.agent.reply(req, { sessionId: 'owner-sess', models: 'invalid' })
            return
          }
          entry.agent.reply(req, { sessionId: `r6-${nextSess++}` })
        })
        entry.agent.on('session/resume', (req) => entry.agent.reply(req, {}))
        entry.agent.on('session/list', (req) => {
          heldListReqs.push(req)
        })
        entry.agent.on('session/close', (req) => {
          const sid = readSessionId(req.params)
          closedIds.push(sid)
          if (sid === 'gen-sess' && heldGenClose === null) {
            heldGenClose = req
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

    // 1. Delayed session/close ack from an earlier rejection must not erase a newer re-resume of the same ID.
    const genLease = await open()
    await expect(
      genLease.start(
        { cwd: home, mcpServers: [], sessionId: 'gen-sess', preferResume: true },
        () => {
          throw new Error('reject-first')
        }
      )
    ).rejects.toThrow('reject-first')
    await vi.waitFor(() => expect(heldGenClose).not.toBeNull())
    await genLease.start({ cwd: home, mcpServers: [], sessionId: 'gen-sess', preferResume: true })
    spawned[0]!.agent.reply(heldGenClose!, {})
    await Promise.resolve()
    await Promise.resolve()
    expect(await genLease.close()).toBe(true)
    expect(closedIds.filter((id) => id === 'gen-sess')).toHaveLength(2)

    // 2. Rival lease receiving an active owner's sessionId on malformed session/new never closes owner's session.
    const owner = await open()
    await owner.start({ cwd: home, mcpServers: [], sessionId: 'owner-sess', preferResume: true })
    const rival = await open()
    nextCreateMode = 'steal-malformed'
    await expect(rival.start({ cwd: home, mcpServers: [] })).rejects.toThrow(/Invalid ACP response/)
    expect(await rival.close()).toBe(true)
    expect(closedIds).not.toContain('owner-sess')

    // 3. Pre-wire local rejection (pending capacity exceeded) clears inFlightCreate so lease.close() succeeds.
    const filler = await open()
    const fillCalls: Promise<unknown>[] = []
    for (let i = 0; i < 128; i += 1) {
      fillCalls.push(filler.listSessions({}).catch(() => undefined))
    }
    await vi.waitFor(() => expect(heldListReqs).toHaveLength(128))
    const capped = await open()
    await expect(capped.start({ cwd: home, mcpServers: [] })).rejects.toThrow(/capacity exceeded/)
    expect(await capped.close()).toBe(true)
    expect(await filler.close()).toBe(true)
    await Promise.all(fillCalls)

    // 3b. Local encode error before wire write clears unresolved create so lease.close() succeeds.
    const encodeErrLease = await open()
    const circular: Record<string, unknown> = {}
    circular.self = circular
    await expect(
      encodeErrLease.start({ cwd: home, mcpServers: [], _meta: circular })
    ).rejects.toThrow(TypeError)
    expect(await encodeErrLease.close()).toBe(true)

    // 4. Unrecoverable session/new ({} and ""), retry on same lease, and late {} reply all retire root and keep close() false until exit.
    const badCreate = await open()
    const emptySidLease = await open()
    const lateEmptyLease = await open()
    nextCreateMode = 'empty-invalid'
    await expect(badCreate.start({ cwd: home, mcpServers: [] })).rejects.toThrow(
      /Invalid ACP response/
    )
    // A second start() retry succeeding on the same lease must NOT overwrite the earlier unresolved {} create.
    await badCreate.start({ cwd: home, mcpServers: [] })
    expect(await badCreate.close()).toBe(false)

    nextCreateMode = 'empty-sid'
    await expect(emptySidLease.start({ cwd: home, mcpServers: [] })).rejects.toThrow(
      /Invalid ACP response/
    )
    expect(await emptySidLease.close()).toBe(false)

    nextCreateMode = 'hold-late-empty'
    const lateStart = lateEmptyLease.start({ cwd: home, mcpServers: [] }).catch(() => undefined)
    await vi.waitFor(() => expect(heldLateEmpty).not.toBeNull())
    lateEmptyLease.handleServerLost(new Error('abandoned'))
    await lateStart
    spawned[0]!.agent.reply(heldLateEmpty!, {})
    await Promise.resolve()
    expect(await lateEmptyLease.close()).toBe(false)

    expect(await owner.close()).toBe(true)
    await vi.waitFor(() => expect(spawned[0]!.process.rootVerdict).toBe('exited'))
    expect(await badCreate.close()).toBe(true)
    expect(await emptySidLease.close()).toBe(true)
    expect(await lateEmptyLease.close()).toBe(true)
    await pool.closeAll()
  })
})

function entryFailUnknown(
  agent: AcpScriptedAgent,
  req: Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0]
): void {
  agent.fail(req, -32002, 'unknown session')
}
