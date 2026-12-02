import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type * as ProcessHost from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'

const osBoundary = vi.hoisted(() => ({
  terminatedJobs: 0,
  releasedJobs: 0,
  spawnCount: 0
}))

vi.mock('../../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({ id: 'win-job-1' }),
    assignProcessToJob: () => true,
    isProcessInJob: () => true,
    terminateJob: () => {
      osBoundary.terminatedJobs += 1
      return true
    },
    releaseJob: () => {
      osBoundary.releasedJobs += 1
      return true
    }
  })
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
      const childState: {
        pid: number
        stdin: PassThrough
        stdout: PassThrough
        stderr: PassThrough
        connected: boolean
        killed: boolean
        exitCode: number | null
        signalCode: NodeJS.Signals | null
        kill: () => boolean
      } = {
        pid: 42_420 + osBoundary.spawnCount,
        stdin,
        stdout,
        stderr,
        connected: false,
        killed: false,
        exitCode: null,
        signalCode: null,
        kill: () => {
          if (!exited) {
            exited = true
            child.killed = true
            child.signalCode = 'SIGTERM'
            stdout.end()
            stderr.end()
            child.emit('exit', null, 'SIGTERM')
            child.emit('close', null, 'SIGTERM')
          }
          return true
        }
      }
      const child = Object.assign(new EventEmitter(), childState)
      // Normal Codex/Claude/ACP agent behavior: exits gracefully with code 0 when stdin closes.
      stdin.on('finish', () => {
        if (exited) {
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

    const rawDaemonClient = {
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
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelayChannel reads only these DaemonClient members.
    const daemonClient = rawDaemonClient as unknown as DaemonClient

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
})
