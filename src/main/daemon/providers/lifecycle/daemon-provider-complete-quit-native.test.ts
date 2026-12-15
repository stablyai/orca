import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WILL_QUIT_TEARDOWN_DEADLINE_MS } from '../../../../shared/app-lifecycle/shutdown/quit-teardown-deadline'
import { daemonRuntimeDirFor } from '../../endpoint/publication/daemon-runtime-dir'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../endpoint/publication/daemon-endpoint-probe'
import { getDaemonSocketPath, getDaemonTokenPath } from '../../launch/daemon-spawner'
import type {
  ProviderRelayAttachResult,
  ProviderRelaySpawnResult
} from '../../protocol/daemon-provider-relay-protocol'
import { DaemonRelayServer } from '../../server/daemon-relay-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { disconnectDaemon } from './daemon-provider-state'

it.runIf(process.platform === 'win32')(
  'complete quit stops a local daemon and its armed ACP agent even when session listing stalls',
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'orca-complete-quit-'))
    const runtimeDir = daemonRuntimeDirFor(profile)
    await mkdir(runtimeDir, { recursive: true })
    const socketPath = getDaemonSocketPath(runtimeDir)
    const tokenPath = getDaemonTokenPath(runtimeDir)
    const server = new DaemonRelayServer({ socketPath, tokenPath })
    const client = new DaemonClient({ socketPath, tokenPath })
    const request = DaemonClient.prototype.request
    const listStall = vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(function (
      this: DaemonClient,
      type,
      ...args
    ) {
      return type === 'listSessions'
        ? new Promise<never>(() => {})
        : request.call(this, type, ...args)
    })
    try {
      await server.start()
      await client.ensureConnected()
      const result = await client.request<ProviderRelaySpawnResult>('relaySpawn', {
        spec: {
          command: process.execPath,
          args: ['-e', 'setInterval(() => {}, 1000)'],
          cwd: profile,
          env: { SystemRoot: process.env.SystemRoot ?? '' },
          ownerExecutable: join(profile, 'orca-provider-exec')
        },
        chatKey: 'bot:complete-quit',
        agent: 'acp:dsh'
      })
      if (!('relayId' in result)) {
        throw new Error(`Could not start the test ACP relay: ${JSON.stringify(result)}`)
      }
      const attached = await client.request<ProviderRelayAttachResult>('relayAttach', {
        relayId: result.relayId,
        fromSeq: 0
      })
      expect(attached.exit).toBeNull()
      await client.request('relayDetach', {
        relayId: result.relayId,
        policy: { idleStopMs: null, markers: [], open: {} }
      })
      client.disconnect()

      await disconnectDaemon({
        stopLocalDaemonsForProfile: profile,
        // ast-grep-ignore: test-no-wall-clock -- The real daemon and child use the desktop quit deadline.
        deadlineAt: Date.now() + WILL_QUIT_TEARDOWN_DEADLINE_MS
      })

      expect(endpointIsProvenDead(await probeSocketConnect(socketPath))).toBe(true)
      expect(() => process.kill(result.pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
    } finally {
      listStall.mockRestore()
      client.disconnect()
      await server.shutdown()
      await rm(profile, { recursive: true, force: true })
    }
  },
  // Native process setup is outside the desktop's daemon shutdown deadline.
  30_000
)
