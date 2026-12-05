import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'

const osBoundary = vi.hoisted(
  (): {
    terminatedJobs: number
    releasedJobs: number
    spawnCount: number
    stdinFinishExitMs: number | null
    deferKillExit: boolean
    assignJobResult: boolean
    terminateJobResult: boolean
    taskkillResult: boolean
    killActiveJobMembers: (() => void) | null
  } => ({
    terminatedJobs: 0,
    releasedJobs: 0,
    spawnCount: 0,
    stdinFinishExitMs: 0,
    deferKillExit: false,
    assignJobResult: true,
    terminateJobResult: true,
    taskkillResult: false,
    killActiveJobMembers: null
  })
)

vi.mock('../../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({ id: 'win-job-1' }),
    assignProcessToJob: () => osBoundary.assignJobResult,
    isProcessInJob: () => osBoundary.assignJobResult,
    terminateJob: () => {
      osBoundary.terminatedJobs += 1
      if (osBoundary.terminateJobResult && !osBoundary.deferKillExit) {
        osBoundary.killActiveJobMembers?.()
      }
      return osBoundary.terminateJobResult
    },
    releaseJob: () => {
      osBoundary.releasedJobs += 1
      return true
    }
  })
}))

vi.mock('../../../pty/process-retirement/windows-process-tree-kill', () => ({
  terminateWindowsProcessTree: async () => osBoundary.taskkillResult
}))

vi.mock('../../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: () => null,
  readWindowsProcessIdentityTableFresh: async () => []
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
      const terminateChild = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (exited) {
          return
        }
        exited = true
        child.exitCode = code
        child.signalCode = signal
        stdout.end()
        stderr.end()
        child.emit('exit', code, signal)
        child.emit('close', code, signal)
      }
      const child = Object.assign(new EventEmitter(), {
        pid: 42_420 + osBoundary.spawnCount,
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
          child.killed = true
          if (!osBoundary.deferKillExit) {
            terminateChild(null, 'SIGTERM')
          }
          return true
        }
      })
      osBoundary.killActiveJobMembers = () => terminateChild(1, null)
      // Normal Codex/Claude/ACP agent behavior: exits gracefully with code 0 when stdin closes.
      stdin.on('finish', () => {
        if (osBoundary.stdinFinishExitMs === 0) {
          terminateChild(0, null)
        } else if (osBoundary.stdinFinishExitMs !== null) {
          setTimeout(() => terminateChild(1, null), osBoundary.stdinFinishExitMs)
        }
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OS-boundary fake ChildProcess for win32 relay spawn.
      return child as unknown as ChildProcess
    }
  }
})

import type { DaemonClient } from '../../transport/client/daemon-client'
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { createClaudeChildTreeReaper } from '../../../claude/child-process/claude-agent-sdk-exit-proof'
import { providerRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { stopListedDedicatedProviderRelay } from '../../../provider-relay/provider-relay-chat-drop'
import { settleEndedKeptProviderRelay } from '../../../provider-relay/provider-relay-ended-settlement'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  withProviderRelayRebind
} from '../../../provider-relay/provider-relay-kept-rebind'
import {
  forgetListedProviderRelayChat,
  keptProviderRelayOutstanding,
  rememberKeptProviderRelay
} from '../../../provider-relay/provider-relay-launch-inventory'
import { ProviderRelayHost } from '../provider-relay-host'

const tempDirs: string[] = []
const CHAT_KEY = 'win32-codex-graceful-delete'

afterEach(async () => {
  vi.useRealTimers()
  osBoundary.terminatedJobs = 0
  osBoundary.releasedJobs = 0
  osBoundary.spawnCount = 0
  osBoundary.stdinFinishExitMs = 0
  osBoundary.deferKillExit = false
  osBoundary.assignJobResult = true
  osBoundary.terminateJobResult = true
  osBoundary.taskkillResult = false
  osBoundary.killActiveJobMembers = null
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

  it('proves forced Windows relay close through the owned job when taskkill fails, while refusing unowned trees', async () => {
    osBoundary.stdinFinishExitMs = null
    osBoundary.taskkillResult = false
    osBoundary.assignJobResult = false

    const dir = await mkdtemp(join(tmpdir(), 'orca-win-relay-forced-'))
    tempDirs.push(dir)

    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.4.291',
      entryPath: null,
      daemonInstance: 'd1',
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

    const unownedSpawn = await host.spawn(
      {
        command: 'C:\\claude\\claude.exe',
        args: ['--output-format', 'stream-json'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      CHAT_KEY,
      undefined,
      'claude'
    )
    expect('relayId' in unownedSpawn).toBe(true)
    if (!('relayId' in unownedSpawn)) {
      return
    }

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
          return {
            ...host.list(payload?.relayIds),
            daemonInstance: 'd1',
            closesFinishedRelays: true
          }
        }
        return {}
      }
    } as unknown as DaemonClient

    vi.useFakeTimers()
    // Unassigned job + failed taskkill leaves descendants unproven even after root handle kill.
    const firstClosePromise = host.close(unownedSpawn.relayId, undefined)
    await vi.advanceTimersByTimeAsync(1_600)
    expect(await firstClosePromise).toBe(false)
    const listedUnproven = host.list([unownedSpawn.relayId]).relays[0]
    expect(listedUnproven?.treeCloseUnproven).toBe(true)

    await expect(
      withProviderRelayRebind(CHAT_KEY, () =>
        settleEndedKeptProviderRelay(
          CHAT_KEY,
          {
            channel: providerRelayChannel(daemonClient),
            info: listedUnproven,
            daemonInstance: 'd1',
            reportsOutputEnded: true
          },
          { connected: true }
        )
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    await host.dispose()

    // Fresh host with an owned job: root exits right at the graceful-timeout boundary before reap, or taskkill fails.
    osBoundary.assignJobResult = true
    osBoundary.stdinFinishExitMs = 1_500
    const ownedDir = await mkdtemp(join(tmpdir(), 'orca-win-relay-owned-'))
    tempDirs.push(ownedDir)
    const ownedHost = new ProviderRelayHost({
      runtimeDir: ownedDir,
      appVersion: '1.4.291',
      entryPath: null,
      daemonInstance: 'd2',
      platform: 'win32',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: ownedDir,
        spawn: spawnManagedProviderProcess,
        reaper: (child, deps) => createClaudeChildTreeReaper(child, { ...deps, platform: 'win32' })
      })
    })
    const ownedSpawn = await ownedHost.spawn(
      {
        command: 'C:\\claude\\claude.exe',
        args: ['--output-format', 'stream-json'],
        cwd: ownedDir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      CHAT_KEY,
      undefined,
      'claude'
    )
    expect('relayId' in ownedSpawn).toBe(true)
    if (!('relayId' in ownedSpawn)) {
      return
    }
    const ownedClosePromise = ownedHost.close(ownedSpawn.relayId, undefined)
    await vi.advanceTimersByTimeAsync(1_600)
    expect(await ownedClosePromise).toBe(true)
    expect(ownedHost.list([ownedSpawn.relayId]).relays).toEqual([])

    await ownedHost.dispose()
  })

  it('settles a treeCloseUnproven Windows relay on retry once a delayed root exit arrives after job termination', async () => {
    osBoundary.stdinFinishExitMs = null
    osBoundary.taskkillResult = false
    osBoundary.deferKillExit = true

    const dir = await mkdtemp(join(tmpdir(), 'orca-win-relay-retry-'))
    tempDirs.push(dir)

    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.4.291',
      entryPath: null,
      daemonInstance: 'd1',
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

    const spawned = await host.spawn(
      {
        command: 'C:\\claude\\claude.exe',
        args: ['--output-format', 'stream-json'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      CHAT_KEY,
      undefined,
      'claude'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    const { relayId } = spawned

    vi.useFakeTimers()
    // First close terminates the owned job, but the OS exit callback has not arrived before forcedExitMs expires.
    const firstClosePromise = host.close(relayId, undefined)
    await vi.advanceTimersByTimeAsync(2_600)
    expect(await firstClosePromise).toBe(false)

    // OS exit callback arrives afterward, leaving an exited relay with treeCloseUnproven: true.
    osBoundary.killActiveJobMembers?.()
    await vi.advanceTimersByTimeAsync(0)

    const stuckInfo = host.list([relayId]).relays[0]
    expect(stuckInfo?.exit).not.toBeNull()
    expect(stuckInfo?.treeCloseUnproven).toBe(true)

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
          return {
            ...host.list(payload?.relayIds),
            daemonInstance: 'd1',
            closesFinishedRelays: true
          }
        }
        return {}
      }
    } as unknown as DaemonClient

    await expect(
      withProviderRelayRebind(CHAT_KEY, () =>
        settleEndedKeptProviderRelay(
          CHAT_KEY,
          {
            channel: providerRelayChannel(daemonClient),
            info: stuckInfo,
            daemonInstance: 'd1',
            reportsOutputEnded: true
          },
          { connected: true }
        )
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayEndedError)
    expect(host.list([relayId]).relays).toEqual([])

    await host.dispose()
  })
})
