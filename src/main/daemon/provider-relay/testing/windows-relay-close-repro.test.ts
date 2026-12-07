import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import * as ProcessHost from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  /** True: simulate native spawnSuspendedChildInJob delivering a handle-held release bound. */
  suspendedSpawn: boolean
  /** Timestamp recorded before CloseHandle on exit when `suspendedSpawn` is true. */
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
  spawned: { kill: () => boolean } | null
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
    }
  })
}))

vi.mock('../../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: (pid: number) =>
    osBoundary.processTable.find((row) => row.pid === pid)?.creationTimeMs ?? null,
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
  spawnSuspendedChildInJob: () => {
    if (!osBoundary.suspendedSpawn) {
      return null
    }
    let releasedAtMs: number | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake spawnProcess ignores its spec arg.
    const child = ProcessHost.spawnProcess({} as never)
    child.prependOnceListener('exit', () => {
      releasedAtMs = osBoundary.handleReleasedAtMs
    })
    return {
      child,
      assigned: osBoundary.jobTakesRoot,
      handleReleasedAtMs: () => releasedAtMs
    }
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

import type { DaemonClient } from '../../transport/client/daemon-client'
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { createClaudeChildTreeReaper } from '../../../claude/child-process/claude-agent-sdk-exit-proof'
import { GRACEFUL_EXIT_MS } from '../../../claude/child-process/claude-child-exit-proof-ladder'
import { providerRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { stopListedDedicatedProviderRelay } from '../../../provider-relay/provider-relay-chat-drop'
import {
  forgetListedProviderRelayChat,
  keptProviderRelayOutstanding,
  rememberKeptProviderRelay
} from '../../../provider-relay/provider-relay-launch-inventory'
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

describe('Suspect 1 (#52836+#54375): Windows relay close after graceful stdin-end exit', () => {
  it('proves tree exit and removes a live Windows relay after graceful stdin-end exit so Codex delete succeeds', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-win-relay-close-'))
    tempDirs.push(dir)

    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.4.287',
      entryPath: null,
      platform: 'win32',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: spawnManagedProviderProcess,
        // Match real Windows runtime where createClaudeChildTreeReaper sees process.platform === 'win32'.
        reaper: (child, deps) => createClaudeChildTreeReaper(child, { ...deps, platform: 'win32' })
      })
    })

    const spawned = await host.spawn(
      {
        command: 'C:\\codex\\codex.exe',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      CHAT_KEY,
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    const { relayId } = spawned

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements only the DaemonClient calls exercised here.
    const daemonClient = {
      getDaemonIdentity: () => ({ providerRelay: true, pid: 1, startedAtMs: 1, launchNonce: 'd1' }),
      onEvent: () => () => {},
      onDisconnected: () => () => {},
      request: async (type: string, payload?: { relayId?: string; relayIds?: string[] }) => {
        if (type === 'relayClose' && payload?.relayId) {
          return { closed: await host.close(payload.relayId, undefined) }
        }
        if (type === 'relayList') {
          return host.list(payload?.relayIds)
        }
        return {}
      }
    } as unknown as DaemonClient

    const firstClose = await host.close(relayId, undefined)
    // A graceful exit never reaches the forced reap, so it costs no process-table read.
    expect(osBoundary.tableReads).toBe(0)
    // ProviderRelayWindowsJobs actually terminated the job in settleExitedJob, yet close() fails.
    expect(osBoundary.terminatedJobs).toBe(1)

    const listedAfterFirstClose = host.list([relayId]).relays
    const retryClose =
      listedAfterFirstClose.length > 0 ? await host.close(relayId, undefined) : true

    if (listedAfterFirstClose.length > 0) {
      rememberKeptProviderRelay(CHAT_KEY, {
        channel: providerRelayChannel(daemonClient),
        info: listedAfterFirstClose[0]
      })
    }
    const deleteStopOk =
      listedAfterFirstClose.length === 0 ? true : await stopListedDedicatedProviderRelay(CHAT_KEY)

    await host.dispose()

    expect(
      {
        firstClose,
        retryClose,
        deleteStopOk,
        remainingCount: listedAfterFirstClose.length,
        treeCloseUnproven: listedAfterFirstClose[0]?.treeCloseUnproven ?? false,
        outstanding: listedAfterFirstClose[0]
          ? keptProviderRelayOutstanding(listedAfterFirstClose[0])
          : false
      },
      'Windows relay whose agent exits gracefully on stdin.end() should prove close, remove relay, and allow chat delete'
    ).toEqual({
      firstClose: true,
      retryClose: true,
      deleteStopOk: true,
      remainingCount: 0,
      treeCloseUnproven: false,
      outstanding: false
    })
  })
})

describe('Windows relay forced close when taskkill cannot report the tree terminated', () => {
  const ROOT_PID = 42_421
  const ROOT_BORN = 1_000
  const SELF = { pid: process.pid, ppid: 1, name: 'orca.exe', creationTimeMs: 1 }
  const ROOT = { pid: ROOT_PID, ppid: SELF.pid, name: 'claude.exe', creationTimeMs: ROOT_BORN }
  const BASH = { pid: 9_001, ppid: ROOT_PID, name: 'bash.exe', creationTimeMs: 1_001 }
  // Git Bash starts its commands outside the job, so ending the job leaves this running.
  const SLEEP = { pid: 9_002, ppid: BASH.pid, name: 'sleep.exe', creationTimeMs: 1_002 }

  beforeEach(() => {
    const realKill = process.kill.bind(process)
    // Windows TerminateProcess against the fake table; nothing real is signalled.
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0) {
        return realKill(pid, 0)
      }
      if (!osBoundary.processTable.some((row) => row.pid === pid)) {
        throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
      }
      osBoundary.terminated.push(pid)
      if (osBoundary.unkillable.includes(pid)) {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
      }
      if (!osBoundary.delayedRemoval.delete(pid)) {
        osBoundary.processTable = osBoundary.processTable.filter((row) => row.pid !== pid)
      }
      return true
    })
  })

  async function spawnRelay(): Promise<{ host: ProviderRelayHost; relayId: string }> {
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
      'claude'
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

  it('ends a snapshot member that outlived a failed taskkill', async () => {
    const { host, relayId, closed } = await forceClosedRelay()
    expect(closed).toBe(true)
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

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

  /** A forced close that can read no snapshot and gets no report from taskkill. */
  async function forceCloseUnreadableTree(waitForCatchUp = false): Promise<{
    host: ProviderRelayHost
    relayId: string
    closed: boolean
  }> {
    const { host, relayId } = await spawnRelay()
    if (waitForCatchUp) {
      await new Promise((resolve) => setImmediate(resolve))
      await Promise.resolve()
    }
    osBoundary.tableUnreadable = true
    osBoundary.taskkill = () => false
    return { host, relayId, closed: await forceClose(host, relayId) }
  }

  // #58044: with no snapshot and the root gone, no retry could ever prove more, so the relay
  // stayed unproven (and its chat refused a new agent) until the daemon stopped.
  it('settles a tree it could not snapshot at close once the job that proved ownership is ended', async () => {
    const { host, relayId, closed } = await forceCloseUnreadableTree(true)
    expect(closed).toBe(true)
    expect(osBoundary.terminatedJobs).toBe(1)
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

  it('leaves an unreadable close unproven when catch-up never proved job ownership', async () => {
    const { host, relayId, closed } = await forceCloseUnreadableTree(false)
    expect(closed).toBe(false)
    expect(osBoundary.terminatedJobs).toBe(1)
    const listed = host.list([relayId]).relays[0]
    expect(listed?.exit).not.toBeNull()
    expect(listed?.treeCloseUnproven).toBe(true)
    expect(listed?.treeCloseRetryable).toBeUndefined()
    await host.dispose()
  })

  it('leaves a tree no job held unproven, without claiming a retry could prove it', async () => {
    osBoundary.jobTakesRoot = false
    const { host, relayId, closed } = await forceCloseUnreadableTree()
    expect(closed).toBe(false)
    expect(await host.close(relayId, undefined)).toBe(false)
    const listed = host.list([relayId]).relays[0]
    expect(listed?.exit).not.toBeNull()
    expect(listed?.treeCloseUnproven).toBe(true)
    expect(listed?.treeCloseRetryable).toBeUndefined()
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

  it('ends the snapshot members itself when the root exits during the snapshot read', async () => {
    osBoundary.suspendedSpawn = true
    const { host, relayId } = await spawnRelay()
    osBoundary.onTableRead = () => {
      osBoundary.onTableRead = null
      osBoundary.processTable = [SELF, BASH, SLEEP]
      osBoundary.spawned?.kill()
    }
    let taskkills = 0
    osBoundary.taskkill = () => {
      taskkills += 1
      return true
    }
    // Its pid is no longer the root's to taskkill, so only the snapshot's identities are ended.
    expect(await forceClose(host, relayId)).toBe(true)
    expect(taskkills).toBe(0)
    expect(osBoundary.terminated).toEqual([BASH.pid, SLEEP.pid])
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

  it('waits briefly for an asynchronously terminated Windows member to leave the process table', async () => {
    const { host, relayId } = await spawnRelay()
    osBoundary.delayedRemoval.add(SLEEP.pid)
    let postKillReads = 0
    osBoundary.taskkill = () => {
      osBoundary.processTable = [SELF, SLEEP]
      osBoundary.spawned?.kill()
      osBoundary.onTableRead = () => {
        if (!osBoundary.terminated.includes(SLEEP.pid)) {
          return
        }
        postKillReads += 1
        // First post-kill verification read still sees the just-terminated process; the follow-up read sees it gone.
        if (postKillReads >= 2) {
          osBoundary.processTable = [SELF]
        }
      }
      return false
    }
    expect(await forceClose(host, relayId)).toBe(true)
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

  it('catches an in-job child and its breakaway grandchild spawned after the pre-kill snapshot', async () => {
    const { host, relayId } = await spawnRelay()
    const lateInJob = { pid: 9_005, ppid: BASH.pid, name: 'helper.exe', creationTimeMs: 1_004 }
    const lateBreakaway = {
      pid: 9_006,
      ppid: lateInJob.pid,
      name: 'node.exe',
      creationTimeMs: 1_005
    }
    osBoundary.outsideJob.add(lateBreakaway.pid)
    osBoundary.unkillable = [lateBreakaway.pid]
    let preKillReadDone = false
    osBoundary.taskkill = () => {
      osBoundary.processTable = [SELF, BASH]
      osBoundary.onTableRead = () => {
        if (!preKillReadDone) {
          preKillReadDone = true
          // Spawned after pre-kill expansion starts, before TerminateProcess(BASH) runs.
          setImmediate(() => {
            osBoundary.processTable.push(lateInJob, lateBreakaway)
          })
        }
      }
      return false
    }
    expect(await forceClose(host, relayId)).toBe(false)
    // Job stays held until the breakaway descendant exits; BASH and lateInJob were ended individually.
    expect(osBoundary.terminated).toEqual([BASH.pid, lateInJob.pid, lateBreakaway.pid])
    expect(osBoundary.terminatedJobs).toBe(0)

    osBoundary.processTable = [SELF]
    expect(await host.close(relayId, undefined)).toBe(true)
    expect(osBoundary.terminatedJobs).toBe(1)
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

  it('stays fail-closed when an earlier job termination already severed the parent chain', async () => {
    const { host, relayId } = await spawnRelay()
    const inJobChild = { pid: 9_009, ppid: ROOT_PID, name: 'helper.exe', creationTimeMs: 1_004 }
    const breakawayGrandchild = {
      pid: 9_010,
      ppid: inJobChild.pid,
      name: 'node.exe',
      creationTimeMs: 1_005
    }
    osBoundary.outsideJob.add(breakawayGrandchild.pid)
    osBoundary.onTerminateJob = () => {
      osBoundary.processTable = [SELF, breakawayGrandchild]
    }
    osBoundary.taskkill = () => {
      osBoundary.processTable = [SELF, inJobChild, breakawayGrandchild]
      void host.windowsJobs.endDetached(50)
      return false
    }

    expect(await forceClose(host, relayId)).toBe(false)
    expect(osBoundary.terminatedJobs).toBe(1)
    expect(await host.close(relayId, undefined)).toBe(false)
    expect(host.list([relayId]).relays[0]?.treeCloseUnproven).toBe(true)
    await host.dispose()
  })

  const ROOT_RELEASED_AT_MS = 2_000
  const flushTurns = async (n = 1): Promise<void> => {
    for (let i = 0; i < n; i += 1) {
      await new Promise<void>((r) => setImmediate(r))
    }
  }
  const makeExitedReaper = (
    wasTerminated?: () => boolean,
    windowsRootHandleReleasedAtMs: () => number | null = () => ROOT_RELEASED_AT_MS
  ) =>
    createClaudeChildTreeReaper(
      { pid: ROOT_PID, kill: () => true },
      {
        site: 'test-late',
        platform: 'win32',
        exited: () => true,
        windowsRootExit: Promise.resolve(),
        windowsRootIdentity: { pid: ROOT_PID, born: ROOT_BORN },
        windowsRootHandleReleasedAtMs,
        ...(wasTerminated && {
          windowsJob: { holds: () => false, terminate: () => false, wasTerminated }
        })
      }
    )

  const exitRootOnRead = (rows: OsBoundary['processTable'], failTableReads = 0): void => {
    osBoundary.onTableRead = () => {
      osBoundary.onTableRead = null
      osBoundary.processTable = rows
      osBoundary.spawned?.kill()
      osBoundary.failTableReads = failTableReads
    }
  }

  it('recovers via late snapshot when the root exits before initial snapshot, ending and verifying breakaway children', async () => {
    osBoundary.suspendedSpawn = true
    const { host, relayId } = await spawnRelay()
    await flushTurns()
    osBoundary.taskkill = () => false
    exitRootOnRead([SELF, BASH, SLEEP], 1)
    expect(await forceClose(host, relayId)).toBe(true)
    expect(osBoundary.terminated).toEqual([BASH.pid, SLEEP.pid])
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

  it('refuses late snapshot after taskkill ran without a pre-kill snapshot', async () => {
    osBoundary.inJob = (pid) => (pid === SLEEP.pid ? null : true)
    const { host, relayId } = await spawnRelay()
    await flushTurns()
    osBoundary.processTable = [SELF, ROOT, { ...BASH, creationTimeMs: undefined }, SLEEP]
    osBoundary.taskkill = () => {
      osBoundary.processTable = [SELF, SLEEP]
      return false
    }

    expect(await forceClose(host, relayId)).toBe(false)
    expect(await host.close(relayId, undefined)).toBe(false)
    expect(host.list([relayId]).relays[0]?.treeCloseUnproven).toBe(true)
    expect(host.list([relayId]).relays[0]?.treeCloseRetryable).toBeUndefined()
    expect(osBoundary.terminated).toEqual([])
    await host.dispose()
  })

  it('refuses late snapshot on root PID reuse and never kills a stranger tree', async () => {
    const stranger = { pid: 9_009, ppid: ROOT_PID, name: 'stranger.exe', creationTimeMs: 5_001 }
    const cases = [
      // Reusing holder still alive, then exits leaving its child behind.
      [
        [SELF, { pid: ROOT_PID, ppid: 4, name: 'svchost.exe', creationTimeMs: 5_000 }, stranger],
        [SELF, stranger]
      ],
      // Reuser spawned a child at the handle-release boundary and exited before the JS callback ran.
      [[SELF, { ...stranger, creationTimeMs: ROOT_RELEASED_AT_MS }], [SELF]],
      // Reuser spawned a child between handle close and a delayed JS callback (well below Date.now()).
      [[SELF, { ...stranger, creationTimeMs: ROOT_RELEASED_AT_MS + 1 }], [SELF]],
      // Missing creationTimeMs on a root-parented row also latches reuse.
      [[SELF, { pid: 9_010, ppid: ROOT_PID, name: 'stranger.exe' }], [SELF]]
    ]
    for (const [firstTable, secondTable] of cases) {
      const reaper = makeExitedReaper()
      osBoundary.processTable = firstTable
      expect(await reaper.reap()).toBe('unverifiable')
      expect(osBoundary.terminated).toEqual([])
      osBoundary.processTable = secondTable
      expect(await reaper.reap()).toBe('unverifiable')
      expect(osBoundary.terminated).toEqual([])
    }
  })

  it('refuses late snapshot and root-exited-during-read snapshot without a handle-held release bound', async () => {
    const unbound = makeExitedReaper(undefined, () => null)
    osBoundary.processTable = [SELF, BASH, SLEEP]
    expect(await unbound.reap()).toBe('unverifiable')
    expect(unbound.treeUnobservable).toBe(true)
    expect(osBoundary.terminated).toEqual([])

    // Also when the root exits during snapshotBeforeKill and a reuser leaves a child at >= releaseMs.
    osBoundary.suspendedSpawn = true
    const { host, relayId } = await spawnRelay()
    exitRootOnRead([
      SELF,
      { pid: 9_009, ppid: ROOT_PID, name: 'stranger.exe', creationTimeMs: ROOT_RELEASED_AT_MS }
    ])
    expect(await forceClose(host, relayId)).toBe(true)
    expect(osBoundary.terminated).toEqual([])
    await host.dispose()
  })

  it('refuses late snapshot if the job terminates mid-read', async () => {
    let killed = false
    const reaper = makeExitedReaper(() => killed)
    osBoundary.processTable = [SELF, BASH, SLEEP]
    osBoundary.onTableRead = () => {
      osBoundary.onTableRead = null
      killed = true
    }
    expect(await reaper.reap()).toBe('unverifiable')
    expect(osBoundary.terminated).toEqual([])
  })

  it('keeps the job intact after a transient late-snapshot table failure so a later close retry succeeds', async () => {
    osBoundary.suspendedSpawn = true
    osBoundary.outsideJob.add(SLEEP.pid)
    const { host, relayId } = await spawnRelay()
    await flushTurns()
    exitRootOnRead([SELF, BASH, SLEEP], 2)
    expect(await forceClose(host, relayId)).toBe(false)
    await flushTurns(2)
    // Deferred job termination keeps in-job BASH alive so the retry can still walk BASH -> SLEEP.
    expect(osBoundary.terminatedJobs).toBe(0)
    expect(host.list([relayId]).relays[0]).toMatchObject({
      treeCloseUnproven: true,
      treeCloseRetryable: true
    })
    expect(await host.close(relayId, undefined)).toBe(true)
    expect(osBoundary.terminated).toEqual([BASH.pid, SLEEP.pid])
    expect(osBoundary.terminatedJobs).toBe(1)
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

  it('cleans up reachable members on late snapshot without proving full tree exit on its own', async () => {
    const reaper = makeExitedReaper()
    osBoundary.unkillable = [SLEEP.pid]
    osBoundary.processTable = [SELF, BASH, SLEEP]
    expect(await reaper.reap()).toBe('live')
    expect(reaper.treeUnobservable).toBe(false)
    expect(osBoundary.terminated).toEqual([BASH.pid, SLEEP.pid])

    // Even once identified members exit (or when BASH exited before the late read leaving SLEEP
    // unreachable), a late snapshot cannot prove the whole tree exited.
    osBoundary.processTable = [SELF]
    expect(await reaper.reap()).toBe('unverifiable')
    expect(reaper.treeUnobservable).toBe(true)

    const orphanedReaper = makeExitedReaper()
    osBoundary.processTable = [SELF, SLEEP]
    expect(await orphanedReaper.reap()).toBe('unverifiable')
    expect(orphanedReaper.treeUnobservable).toBe(true)
  })

  it('keeps close unproven on late snapshot without job ownership when a breakaway grandchild may survive', async () => {
    osBoundary.suspendedSpawn = true
    osBoundary.jobTakesRoot = false
    const { host, relayId } = await spawnRelay()
    osBoundary.taskkill = () => false
    // Both root and BASH exit before the late read, leaving breakaway SLEEP unreachable.
    exitRootOnRead([SELF, SLEEP], 1)
    expect(await forceClose(host, relayId)).toBe(false)
    expect(await host.close(relayId, undefined)).toBe(false)
    expect(host.list([relayId]).relays[0]).toMatchObject({ treeCloseUnproven: true })
    expect(host.list([relayId]).relays[0]?.treeCloseRetryable).toBeUndefined()
    await host.dispose()
  })

  it('blocks owned-job settlement while a late-snapshotted breakaway member is still live', async () => {
    osBoundary.suspendedSpawn = true
    osBoundary.unkillable = [SLEEP.pid]
    const { host, relayId } = await spawnRelay()
    await flushTurns()
    osBoundary.taskkill = () => false
    exitRootOnRead([SELF, BASH, SLEEP], 1)
    expect(await forceClose(host, relayId)).toBe(false)
    expect(osBoundary.terminated).toEqual([BASH.pid, SLEEP.pid])
    expect(osBoundary.terminatedJobs).toBe(0)
    expect(host.list([relayId]).relays[0]).toMatchObject({
      treeCloseUnproven: true,
      treeCloseRetryable: true
    })
    osBoundary.processTable = [SELF]
    expect(await host.close(relayId, undefined)).toBe(true)
    expect(osBoundary.terminatedJobs).toBe(1)
    expect(host.list([relayId]).relays).toEqual([])
    await host.dispose()
  })

  it('refuses late snapshot on retry when no handle-held release bound was captured', async () => {
    osBoundary.inJob = (pid) => (pid === SLEEP.pid ? null : true)
    const { host, relayId } = await spawnRelay()
    await flushTurns()
    exitRootOnRead([SELF, SLEEP], 3)
    expect(await forceClose(host, relayId)).toBe(false)
    await flushTurns(2)
    expect(await host.close(relayId, undefined)).toBe(false)
    expect(host.list([relayId]).relays[0]?.treeCloseUnproven).toBe(true)
    expect(host.list([relayId]).relays[0]?.treeCloseRetryable).toBeUndefined()
    expect(osBoundary.terminated).toEqual([])
    await host.dispose()
  })
})
