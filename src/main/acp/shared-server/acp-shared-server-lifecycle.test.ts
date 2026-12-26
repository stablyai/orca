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
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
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

const dirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('AcpSharedServerPool wire ordering and retirement lifecycle', () => {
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
