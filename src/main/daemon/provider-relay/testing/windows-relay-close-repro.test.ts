import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import * as ProcessHost from '@orca/process-host'
import * as processTable from '../../../windows/windows-process-table'
import { prepareCodexSessionDelete } from '../../../codex/structured/session-lifecycle/codex-structured-session-close'
import type { CodexSession } from '../../../codex/structured/session-lifecycle/codex-structured-session-state'
import { afterEach, describe, expect, it, vi } from 'vitest'

type OsBoundary = {
  terminatedJobs: number
  releasedJobs: number
  spawnCount: number
  exitOnStdinEnd: boolean
  processTable: { pid: number; ppid: number; name: string; creationTimeMs?: number }[]
  tableReads: number
  tableUnreadable: boolean
  /** False: the job can't take the root, so nothing owns its tree. */
  jobTakesRoot: boolean
  suspendedSpawn: boolean
  handleReleasedAtMs: number | null
  inJob: ((pid: number) => boolean | null) | null
  /** taskkill /T /F's report; null reports the tree terminated. */
  taskkill: (() => boolean) | null
  onTableRead: (() => void) | null
  failTableReads: number
  /** Pids TerminateProcess was asked to end. */
  terminated: number[]
  /** Pids whose TerminateProcess is denied. */
  unkillable: number[]
  /** Pids removed from processTable only on the next table read after TerminateProcess (async kernel teardown). */
  delayedRemoval: Set<number>
  /** Pids that broke away from the Windows job. */
  outsideJob: Set<number>
  /** Hook invoked when TerminateJobObject runs. */
  onTerminateJob: (() => void) | null
  spawned: { kill: () => boolean; stdin: PassThrough } | null
}

const osBoundary = vi.hoisted((): OsBoundary => ({
  terminatedJobs: 0,
  releasedJobs: 0,
  spawnCount: 0,
  exitOnStdinEnd: true,
  processTable: [],
  tableReads: 0,
  tableUnreadable: false,
  jobTakesRoot: true,
  suspendedSpawn: false,
  handleReleasedAtMs: 2_000,
  inJob: null,
  taskkill: null,
  onTableRead: null,
  failTableReads: 0,
  terminated: [],
  unkillable: [],
  delayedRemoval: new Set<number>(),
  outsideJob: new Set<number>(),
  onTerminateJob: null,
  spawned: null
}))

vi.mock('../../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({ id: 'win-job-1' }),
    assignProcessToJob: () => osBoundary.jobTakesRoot,
    isProcessInJob: (_job: unknown, pid: number) =>
      osBoundary.inJob ? osBoundary.inJob(pid) : !osBoundary.outsideJob.has(pid),
    terminateJob: () => {
      osBoundary.terminatedJobs += 1
      osBoundary.onTerminateJob?.()
      return true
    },
    releaseJob: () => {
      osBoundary.releasedJobs += 1
      return true
    },
    cancelSpawn: () => {}
  })
}))

vi.mock('../../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: (pid: number) =>
    osBoundary.processTable.find((row) => row.pid === pid)?.creationTimeMs ?? null,
  windowsProcessTreeAddon: () => ({
    terminateProcessByIdentity: (pid: number, born: number) => {
      if (!osBoundary.processTable.some((r) => r.pid === pid && r.creationTimeMs === born)) {
        return false
      }
      osBoundary.terminated.push(pid)
      if (osBoundary.unkillable.includes(pid)) {
        return false
      }
      if (!osBoundary.delayedRemoval.delete(pid)) {
        osBoundary.processTable = osBoundary.processTable.filter((r) => r.pid !== pid)
      }
      return true
    }
  }),
  readWindowsProcessIdentityTableFresh: async () => {
    osBoundary.tableReads += 1
    osBoundary.onTableRead?.()
    // The native read completes off-thread.
    await new Promise((resolve) => setImmediate(resolve))
    if (osBoundary.tableUnreadable) {
      throw new Error('windows process table timed out')
    }
    if (osBoundary.failTableReads > 0) {
      osBoundary.failTableReads -= 1
      throw new Error('windows process table unavailable')
    }
    return [...osBoundary.processTable]
  }
}))

vi.mock('../../../pty/process-retirement/windows-process-tree-kill', () => ({
  terminateWindowsProcessTree: async () => osBoundary.taskkill?.() ?? true
}))

vi.mock('../../../windows/windows-job-suspended-child', () => ({
  spawnSuspendedChildInJob: (
    _api: unknown,
    _job: unknown,
    _spec: unknown,
    options?: {
      onCreated?: (created: { assigned: boolean; handleReleasedAtMs: () => number | null }) => void
    }
  ) => {
    let releasedAtMs: number | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake spawnProcess ignores its spec arg.
    const child = ProcessHost.spawnProcess({} as never)
    const ready = Promise.withResolvers<void>()
    Object.assign(child, { ready: ready.promise, cancelStart: () => false })
    child.prependOnceListener('exit', () => (releasedAtMs = osBoundary.handleReleasedAtMs))
    queueMicrotask(() => {
      options?.onCreated?.({
        assigned: osBoundary.jobTakesRoot,
        handleReleasedAtMs: () => releasedAtMs
      })
      ready.resolve()
    })
    return { child, assigned: osBoundary.jobTakesRoot, handleReleasedAtMs: () => releasedAtMs }
  }
}))

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    spawnProcess: (): ChildProcess => {
      osBoundary.spawnCount += 1
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      let exited = false
      const pid = 42_420 + osBoundary.spawnCount
      const child = Object.assign(new EventEmitter(), {
        pid,
        stdin,
        stdout,
        stderr,
        connected: false,
        killed: false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ChildProcess permits null before exit.
        exitCode: null as number | null,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ChildProcess permits null before exit.
        signalCode: null as NodeJS.Signals | null,
        kill: () => {
          if (!exited) {
            exited = true
            child.killed = true
            child.signalCode = 'SIGTERM'
            stdout.end()
            stderr.end()
            // Node reports a TerminateProcess'd child's exit on a later turn of the loop.
            setImmediate(() => {
              child.emit('exit', null, 'SIGTERM')
              child.emit('close', null, 'SIGTERM')
            })
          }
          return true
        }
      })
      osBoundary.spawned = child
      // Normal Codex/Claude/ACP agent behavior: exits gracefully with code 0 when stdin closes.
      stdin.on('finish', () => {
        if (exited || !osBoundary.exitOnStdinEnd) {
          return
        }
        exited = true
        child.exitCode = 0
        stdout.end()
        stderr.end()
        child.emit('exit', 0, null)
        child.emit('close', 0, null)
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OS-boundary fake ChildProcess for win32 relay spawn.
      return child as unknown as ChildProcess
    }
  }
})
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { createClaudeChildTreeReaper } from '../../../claude/child-process/claude-agent-sdk-exit-proof'
import { GRACEFUL_EXIT_MS } from '../../../claude/child-process/claude-child-exit-proof-ladder'
import { forgetListedProviderRelayChat } from '../../../provider-relay/provider-relay-launch-inventory'
import { ProviderRelayHost } from '../provider-relay-host'

const tempDirs: string[] = []
const CHAT_KEY = 'win32-codex-graceful-delete'

afterEach(async () => {
  osBoundary.terminatedJobs = 0
  osBoundary.releasedJobs = 0
  osBoundary.spawnCount = 0
  osBoundary.exitOnStdinEnd = true
  osBoundary.processTable = []
  osBoundary.tableReads = 0
  osBoundary.tableUnreadable = false
  osBoundary.jobTakesRoot = true
  osBoundary.suspendedSpawn = false
  osBoundary.handleReleasedAtMs = 2_000
  osBoundary.inJob = null
  osBoundary.taskkill = null
  osBoundary.onTableRead = null
  osBoundary.failTableReads = 0
  osBoundary.terminated = []
  osBoundary.unkillable = []
  osBoundary.delayedRemoval.clear()
  osBoundary.outsideJob.clear()
  osBoundary.onTerminateJob = null
  osBoundary.spawned = null
  vi.restoreAllMocks()
  forgetListedProviderRelayChat(CHAT_KEY)
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('Windows relay forced close when taskkill cannot report the tree terminated', () => {
  const ROOT_PID = 42_421
  const ROOT_BORN = 1_000
  const SELF = { pid: process.pid, ppid: 1, name: 'orca.exe', creationTimeMs: 1 }
  const ROOT = { pid: ROOT_PID, ppid: SELF.pid, name: 'claude.exe', creationTimeMs: ROOT_BORN }
  const BASH = { pid: 9_001, ppid: ROOT_PID, name: 'bash.exe', creationTimeMs: 1_001 }
  // Git Bash starts its commands outside the job, so ending the job leaves this running.
  const SLEEP = { pid: 9_002, ppid: BASH.pid, name: 'sleep.exe', creationTimeMs: 1_002 }

  async function spawnRelay(
    agent = 'claude'
  ): Promise<{ host: ProviderRelayHost; relayId: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'orca-win-relay-forced-'))
    tempDirs.push(dir)
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.4.291',
      entryPath: null,
      platform: 'win32',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: spawnManagedProviderProcess,
        reaper: (child, deps) => createClaudeChildTreeReaper(child, { ...deps, platform: 'win32' })
      })
    })
    // An agent busy in teardown ignores stdin EOF, so the close escalates to taskkill /T /F.
    osBoundary.exitOnStdinEnd = false
    osBoundary.processTable = [SELF, ROOT, BASH, SLEEP]
    const spawned = await host.spawn(
      {
        command: 'C:\\claude\\claude.exe',
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'win32-forced-close',
      undefined,
      agent
    )
    if (!('relayId' in spawned)) {
      throw new Error('expected a relay')
    }
    expect(spawned.pid).toBe(ROOT_PID)
    return { host, relayId: spawned.relayId }
  }

  async function forceClose(host: ProviderRelayHost, relayId: string): Promise<boolean> {
    // Only the close's own deadlines run on the fake clock; the spool's file I/O stays real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      let settled = false
      const closing = host.close(relayId, undefined).finally(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(GRACEFUL_EXIT_MS)
      for (let step = 0; !settled && step < 40; step += 1) {
        await vi.advanceTimersByTimeAsync(50)
      }
      expect(settled).toBe(true)
      return await closing
    } finally {
      vi.useRealTimers()
    }
  }

  it.each([true, false])(
    'reaps only the escaped command on Codex close (EOF exit %s)',
    async (graceful) => {
      const { host, relayId } = await spawnRelay('codex-app-server')
      osBoundary.exitOnStdinEnd = graceful
      osBoundary.outsideJob.add(SLEEP.pid)
      const other = { ...SLEEP, pid: 9003, ppid: 7000 }
      osBoundary.processTable.push(other)
      osBoundary.spawned!.stdin.prependOnceListener('finish', () => {
        osBoundary.processTable = graceful ? [SELF, SLEEP, other] : [SELF, ROOT, SLEEP, other]
      })
      osBoundary.taskkill = () => {
        osBoundary.processTable = [SELF, SLEEP, other]
        return true
      }
      expect(
        graceful ? await host.close(relayId, undefined) : await forceClose(host, relayId)
      ).toBe(true)
      expect(osBoundary.processTable).toEqual([SELF, other])
      await host.dispose()
    }
  )

  it('keeps a successful forced Codex close when the process table hangs after the kill', async () => {
    const { host, relayId } = await spawnRelay('codex-app-server')
    let killedAt = 0
    let elapsed = 0
    osBoundary.taskkill = () => {
      killedAt = performance.now()
      vi.spyOn(processTable, 'readWindowsProcessIdentityTableFresh').mockReturnValue(
        new Promise(() => {})
      )
      return true
    }
    osBoundary.onTerminateJob = () => {
      elapsed = performance.now() - killedAt
    }
    expect(await forceClose(host, relayId)).toBe(true)
    expect(elapsed).toBeGreaterThanOrEqual(1_000)
    expect(elapsed).toBeLessThan(1_200)
    await host.dispose()
  })

  it.each(['voluntary', 'forced', 'verified fallback'])(
    'ends the job on %s Codex close even when an escaped command resists termination',
    async (kind) => {
      const { host, relayId } = await spawnRelay('codex-app-server')
      osBoundary.exitOnStdinEnd = kind === 'voluntary'
      osBoundary.outsideJob.add(SLEEP.pid)
      osBoundary.unkillable.push(SLEEP.pid)
      osBoundary.spawned!.stdin.prependOnceListener('finish', () => {
        osBoundary.processTable = kind === 'voluntary' ? [SELF, SLEEP] : [SELF, ROOT, SLEEP]
      })
      osBoundary.taskkill = () => {
        osBoundary.processTable = [SELF, SLEEP]
        return kind === 'forced'
      }
      expect(
        kind === 'voluntary'
          ? await host.close(relayId, undefined)
          : await forceClose(host, relayId)
      ).toBe(true)
      expect(osBoundary.terminated).toContain(SLEEP.pid)
      expect(osBoundary.terminatedJobs).toBe(1)
      await host.dispose()
    }
  )

  it('reaps commands from both sides of the delete interrupt without touching a reused PID', async () => {
    const { host, relayId } = await spawnRelay('codex-app-server')
    osBoundary.exitOnStdinEnd = true
    osBoundary.outsideJob.add(SLEEP.pid)
    const shell = { ...BASH, pid: 9004, creationTimeMs: 1100 }
    const second = { ...SLEEP, pid: 9005, ppid: shell.pid, creationTimeMs: 1101 }
    osBoundary.outsideJob.add(second.pid)
    const reused = { ...BASH, ppid: 7000, creationTimeMs: 2001 }
    const socket = new PassThrough()
    socket.resume()
    await host.attach('client', { socket }, relayId, 0)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delete reads only this thread and connection.
    const session = {
      threadId: 'chat',
      connection: {
        captureBeforeDelete: () => host.captureBeforeDelete('client', relayId),
        request: async (method: string) => {
          if (method === 'thread/loaded/list') {
            return { data: ['chat'] }
          }
          if (method === 'thread/turns/list') {
            return { data: [{ id: 'turn', status: 'inProgress' }] }
          }
          if (method === 'turn/interrupt') {
            osBoundary.processTable = [SELF, ROOT, reused, SLEEP, shell, second]
          }
          return {}
        }
      }
    } as unknown as CodexSession
    await prepareCodexSessionDelete(session, undefined, undefined)
    expect(osBoundary.processTable).toContain(reused)
    osBoundary.spawned!.stdin.prependOnceListener('finish', () => {
      osBoundary.processTable = [SELF, reused, SLEEP, second]
    })
    expect(await host.close(relayId, undefined)).toBe(true)
    expect(osBoundary.processTable).toEqual([SELF, reused])
    await host.dispose()
  })

  async function forceClosedRelay(): Promise<{
    host: ProviderRelayHost
    relayId: string
    closed: boolean
  }> {
    const { host, relayId } = await spawnRelay()
    const readsBeforeClose = osBoundary.tableReads
    let readsBeforeTaskkill = -1
    // taskkill fails (a member exited mid-walk); the job then ends what it holds.
    osBoundary.taskkill = () => {
      readsBeforeTaskkill = osBoundary.tableReads - readsBeforeClose
      osBoundary.processTable = [SELF, SLEEP]
      return false
    }
    const closed = await forceClose(host, relayId)
    // The forced reap read the tree once, before taskkill could orphan any of it.
    expect(readsBeforeTaskkill).toBe(1)
    expect(osBoundary.terminated).toEqual([SLEEP.pid])
    return { host, relayId, closed }
  }

  it('stays unproven while a member it cannot end, or a later child of one, still runs', async () => {
    osBoundary.unkillable = [SLEEP.pid]
    const { host, relayId, closed } = await forceClosedRelay()
    expect(closed).toBe(false)
    expect(await host.close(relayId, undefined)).toBe(false)

    osBoundary.outsideJob.add(9_003)
    osBoundary.processTable = [
      SELF,
      { pid: 9_003, ppid: SLEEP.pid, name: 'node.exe', creationTimeMs: 1_003 }
    ]
    expect(await host.close(relayId, undefined)).toBe(false)

    osBoundary.processTable = [SELF, { ...SLEEP, creationTimeMs: undefined }]
    expect(await host.close(relayId, undefined)).toBe(false)
    // It still watches known tree processes, so no app may settle this relay for it.
    expect(host.list([relayId]).relays[0]).toMatchObject({
      treeCloseUnproven: true,
      treeCloseRetryable: true
    })

    osBoundary.processTable = [SELF]
    expect(await host.close(relayId, undefined)).toBe(true)
    await host.dispose()
  })

  it('neither ends nor waits on processes that reused the tree pids', async () => {
    osBoundary.unkillable = [SLEEP.pid]
    const { host, relayId, closed } = await forceClosedRelay()
    expect(closed).toBe(false)
    osBoundary.processTable = [
      SELF,
      { pid: SLEEP.pid, ppid: 4, name: 'svchost.exe', creationTimeMs: 5_000 },
      { pid: 9_004, ppid: SLEEP.pid, name: 'conhost.exe', creationTimeMs: 5_001 },
      { pid: ROOT_PID, ppid: 4, name: 'svchost.exe', creationTimeMs: 6_000 }
    ]
    expect(await host.close(relayId, undefined)).toBe(true)
    expect(osBoundary.terminated).toEqual([SLEEP.pid])
    await host.dispose()
  })

  it('expands an in-job member’s later breakaway child before terminating the Windows job', async () => {
    const { host, relayId } = await spawnRelay()
    const inJobChild = { pid: 9_005, ppid: ROOT_PID, name: 'helper.exe', creationTimeMs: 1_004 }
    const breakawayChild = { pid: 9_006, ppid: BASH.pid, name: 'node.exe', creationTimeMs: 1_005 }
    osBoundary.outsideJob.add(breakawayChild.pid)
    osBoundary.taskkill = () => {
      // Both children started after the snapshot; BASH and inJobChild stay in the job, breakawayChild does not.
      osBoundary.processTable = [SELF, BASH, SLEEP, inJobChild, breakawayChild]
      return false
    }
    expect(await forceClose(host, relayId)).toBe(true)
    expect(osBoundary.terminatedJobs).toBe(1)
    expect(osBoundary.terminated).toEqual([BASH.pid, SLEEP.pid, breakawayChild.pid, inJobChild.pid])
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

  it('keeps the job intact across transient pre-kill read failures so a later close retry settles cleanly', async () => {
    const { host, relayId } = await spawnRelay()
    const inJobChild = { pid: 9_007, ppid: ROOT_PID, name: 'helper.exe', creationTimeMs: 1_004 }
    const breakawayGrandchild = {
      pid: 9_008,
      ppid: inJobChild.pid,
      name: 'node.exe',
      creationTimeMs: 1_005
    }
    osBoundary.outsideJob.add(breakawayGrandchild.pid)
    osBoundary.taskkill = () => {
      osBoundary.processTable = [SELF, inJobChild, breakawayGrandchild]
      osBoundary.tableUnreadable = true
      return false
    }

    expect(await forceClose(host, relayId)).toBe(false)
    await new Promise((resolve) => setImmediate(resolve))
    // Neither the close nor deferred settleExitedJob may terminate the job while the table is unreadable.
    expect(osBoundary.terminated).toEqual([])
    expect(osBoundary.terminatedJobs).toBe(0)
    expect(host.list([relayId]).relays[0]).toMatchObject({
      treeCloseUnproven: true,
      treeCloseRetryable: true
    })

    osBoundary.tableUnreadable = false
    expect(await host.close(relayId, undefined)).toBe(true)
    expect(osBoundary.terminated).toEqual([inJobChild.pid, breakawayGrandchild.pid])
    expect(osBoundary.terminatedJobs).toBe(1)
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

  const ROOT_RELEASED_AT_MS = 2_000
  const makeExitedReaper = (wasTerminated = () => false) =>
    createClaudeChildTreeReaper(
      { pid: ROOT_PID, kill: () => true },
      {
        site: 'test-late',
        platform: 'win32',
        exited: () => true,
        windowsRootExit: Promise.resolve(),
        windowsRootIdentity: { pid: ROOT_PID, born: ROOT_BORN },
        windowsRootHandleReleasedAtMs: () => osBoundary.handleReleasedAtMs,
        windowsJob: {
          holds: (p) => !osBoundary.outsideJob.has(p),
          terminate: () => false,
          wasTerminated
        }
      }
    )
  const strangerRow = (pid: number, creationTimeMs?: number) => ({
    pid,
    ppid: ROOT_PID,
    name: 'stranger.exe',
    ...(creationTimeMs !== undefined && { creationTimeMs })
  })

  it('refuses late snapshot on root PID reuse, missing bound, or mid-read job termination', async () => {
    const reuser = { pid: ROOT_PID, ppid: 4, name: 'svchost.exe', creationTimeMs: 5_000 }
    for (const firstTable of [
      [SELF, reuser, strangerRow(9_009, 5_001)],
      [SELF, strangerRow(9_009, ROOT_RELEASED_AT_MS)],
      [SELF, strangerRow(9_009, ROOT_RELEASED_AT_MS + 1)],
      [SELF, strangerRow(9_010)]
    ]) {
      const reaper = makeExitedReaper()
      osBoundary.processTable = firstTable
      expect(await reaper.reap()).toBe('unverifiable')
      const reads = osBoundary.tableReads
      osBoundary.processTable = [SELF, BASH]
      expect(await reaper.reap()).toBe('unverifiable')
      expect([osBoundary.tableReads, osBoundary.terminated]).toEqual([reads, []])
    }
    osBoundary.handleReleasedAtMs = null
    osBoundary.processTable = [SELF, BASH, SLEEP]
    const unbound = makeExitedReaper()
    expect([await unbound.reap(), unbound.treeUnobservable]).toEqual(['unverifiable', true])
    osBoundary.handleReleasedAtMs = ROOT_RELEASED_AT_MS
    let killed = false
    const midRead = makeExitedReaper(() => killed)
    osBoundary.onTableRead = () => ((osBoundary.onTableRead = null), (killed = true))
    expect([await midRead.reap(), osBoundary.terminated]).toEqual(['unverifiable', []])
  })
})
