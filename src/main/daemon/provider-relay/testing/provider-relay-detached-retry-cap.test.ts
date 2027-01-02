// Regression: a detached ended relay whose Windows descendant-tree close can never be
// proven dead must stop re-arming 24h retention timers forever and force-reap instead.
// Issue #103309: real Windows logs show relays alive up to 141h (≈6×24h retry cycles),
// holding whole agent process trees, because expireUnsettledRelay's finally block
// re-arms ProviderRelayEndedRetention.scheduleRetry without any cap or surfacing.
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import type * as ProcessHost from '@orca/process-host'
import { forgetListedProviderRelayChat } from '../../../provider-relay/provider-relay-launch-inventory'
import { ProviderRelayHost } from '../provider-relay-host'
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { createClaudeChildTreeReaper } from '../../../claude/child-process/claude-agent-sdk-exit-proof'
import { afterEach, describe, expect, it, vi } from 'vitest'

type OsBoundary = {
  processTable: { pid: number; ppid: number; name: string; creationTimeMs?: number }[]
  taskkill: (() => boolean) | null
  unkillable: number[]
  outsideJob: Set<number>
  exitOnStdinEnd: boolean
  spawned: { kill: () => boolean; stdin: PassThrough } | null
}

const osBoundary = vi.hoisted((): OsBoundary => ({
  processTable: [],
  taskkill: null,
  unkillable: [],
  outsideJob: new Set<number>(),
  exitOnStdinEnd: true,
  spawned: null
}))

vi.mock('../../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({ id: 'win-job-1' }),
    assignProcessToJob: () => true,
    isProcessInJob: (_job: unknown, pid: number) => !osBoundary.outsideJob.has(pid),
    terminateJob: () => true,
    releaseJob: () => true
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
      if (osBoundary.unkillable.includes(pid)) {
        return false
      }
      osBoundary.processTable = osBoundary.processTable.filter((r) => r.pid !== pid)
      return true
    }
  }),
  readWindowsProcessIdentityTableFresh: async () => {
    await new Promise((resolve) => setImmediate(resolve))
    return [...osBoundary.processTable]
  }
}))

vi.mock('../../../pty/process-retirement/windows-process-tree-kill', () => ({
  terminateWindowsProcessTree: async () => osBoundary.taskkill?.() ?? false
}))

vi.mock('../../../windows/windows-job-suspended-child', () => ({
  spawnSuspendedChildInJob: () => null
}))

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    spawnProcess: (): ChildProcess => {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      let exited = false
      const pid = 42_421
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
            setImmediate(() => {
              child.emit('exit', null, 'SIGTERM')
              child.emit('close', null, 'SIGTERM')
            })
          }
          return true
        }
      })
      osBoundary.spawned = child
      // Normal agent behavior: exits gracefully with code 0 when stdin closes.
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

const tempDirs: string[] = []
const CHAT_KEY = 'win32-detached-retry-cap'
const SELF = { pid: 1, ppid: 0, name: 'orca.exe', creationTimeMs: 1 }
const ROOT = { pid: 42_421, ppid: 1, name: 'claude.exe', creationTimeMs: 1_000 }
const BASH = { pid: 9_001, ppid: 42_421, name: 'bash.exe', creationTimeMs: 1_001 }
const SLEEP = { pid: 9_002, ppid: 9_001, name: 'sleep.exe', creationTimeMs: 1_002 }

afterEach(async () => {
  osBoundary.processTable = []
  osBoundary.taskkill = null
  osBoundary.unkillable = []
  osBoundary.outsideJob.clear()
  osBoundary.spawned = null
  vi.restoreAllMocks()
  forgetListedProviderRelayChat(CHAT_KEY)
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('Detached ended relay with an unprovable Windows tree', () => {
  it('stops re-arming the 24h retry after a bounded number of attempts instead of living forever', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-win-relay-cap-'))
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
    osBoundary.processTable = [SELF, ROOT, BASH, SLEEP]
    // The escaped command can never be proven dead: taskkill reports failure and the
    // escaped pid resists identity termination. This is the reporter's `unverifiable`.
    osBoundary.taskkill = () => false
    osBoundary.outsideJob.add(SLEEP.pid)
    osBoundary.unkillable.push(SLEEP.pid)
    const spawned = await host.spawn(
      {
        command: 'C:\\claude\\claude.exe',
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      CHAT_KEY,
      undefined,
      'claude'
    )
    if (!('relayId' in spawned)) {
      throw new Error('expected a relay')
    }
    const relayId = spawned.relayId
    // The agent run finishes while no client is attached: the relay settles, the host
    // schedules ended-relay expiry, and every expiry attempt fails to prove the tree.
    osBoundary.spawned!.kill()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      // Eight days of 24h cycles: with any bounded cap this has long since reaped.
      for (let day = 0; day < 8; day += 1) {
        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
        await vi.advanceTimersByTimeAsync(120_000)
      }
    } finally {
      vi.useRealTimers()
    }
    // Desired behavior: after the retry cap the daemon force-reaps (kills the job, logs
    // the unproven state, drops the relay). Today the relay stays pinned forever.
    expect(host.list([relayId]).relays).toHaveLength(0)
    await host.dispose()
  })
})

describe('Armed detached relay whose policy opts out of idle stop', () => {
  it('reaps it within the armed-detached backstop instead of keeping it attachable forever', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-win-armed-cap-'))
    tempDirs.push(dir)
    const events: [string, Record<string, unknown> | undefined][] = []
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.4.291',
      entryPath: null,
      platform: 'win32',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: (event: string, details?: Record<string, unknown>) => events.push([event, details]),
      prepareDirectory: async () => ({
        directory: dir,
        spawn: spawnManagedProviderProcess,
        reaper: (child, deps) => createClaudeChildTreeReaper(child, { ...deps, platform: 'win32' })
      })
    })
    osBoundary.processTable = [SELF, ROOT, BASH, SLEEP]
    const spawned = await host.spawn(
      {
        command: 'C:\\claude\\claude.exe',
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      CHAT_KEY,
      undefined,
      'claude'
    )
    if (!('relayId' in spawned)) {
      throw new Error('expected a relay')
    }
    const relayId = spawned.relayId
    // The app's detach policy: tracked work group with nothing open (the reporter's
    // `armed: true, busy: false`) and idleStopMs null = "never stop for being idle".
    const policy = { idleStopMs: null, markers: [], open: { look: [] } }
    // Fake clock before the detach: the backstop timer is armed inside detach itself.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    try {
      await host.attach('client-1', { socket: new PassThrough() }, relayId, 0, policy)
      await host.detach('client-1', relayId, policy)
      // Past the 24h armed-detached backstop plus the close ladder's grace.
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 + 180_000)
    } finally {
      vi.useRealTimers()
    }
    // The backstop must have stopped the agent process (the leak in #103309 kept it
    // alive and attachable for days). Removal from the listing follows once the ended
    // relay's own bounded retention drains; what must not survive is the live process.
    expect(host.sessionCounts().runningRelays).toBe(0)
    const stopped = events.find(([event]) => event === 'relay-idle-stop')
    expect(stopped).toBeDefined()
    await host.dispose()
  })
})
