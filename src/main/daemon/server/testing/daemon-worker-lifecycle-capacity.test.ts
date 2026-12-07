import { expect, it, vi } from 'vitest'
import { Socket } from 'node:net'
import { DaemonWorkerLifecycle } from '../daemon-worker-lifecycle'
import { DaemonClientConnections } from '../daemon-client-connections'
import { DaemonStreamDataBatcher } from '../../transport/stream/daemon-stream-data-batcher'
import { createNoopDaemonFileLog } from '../../observability/daemon-file-log'

it.skipIf(process.platform !== 'darwin')(
  'keeps replay tombstones bounded and identifies exhausted launch capacity',
  async () => {
    vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '0')
    const control = new Socket()
    const stream = new Socket()
    const pair = {
      clientId: 'budget-owner',
      controlSocket: control,
      streamSocket: stream,
      authenticatedPairEstablished: true
    }
    const streams = new DaemonStreamDataBatcher(() => pair)
    const connections = new DaemonClientConnections({
      token: 'isolated-budget-fixture',
      protocolVersion: 0,
      identity: {
        launchNonce: null,
        startedAtMs: null,
        entryPath: null,
        appVersion: null,
        spawnerExecPath: null
      },
      log: createNoopDaemonFileLog(),
      streamDataBatcher: streams,
      isAcceptingWork: () => true,
      onTransportChanged() {},
      onConnectionAccepted() {},
      onAuthenticatedPair() {},
      onLastAuthenticatedClientDisconnected() {},
      onControlRequest() {},
      onControlReplaced() {},
      onClientDisconnected() {},
      onStreamDisconnected() {}
    })
    vi.spyOn(connections, 'get').mockReturnValue(pair)
    const lifecycle = new DaemonWorkerLifecycle(connections, streams)
    const plan = {
      helperPath: '/app/helper',
      socketRoot: '/app/private',
      codexNativePath: '/bin/codex',
      launcherPaths: []
    }
    try {
      for (let i = 0; i < 1024; i++) {
        lifecycle
          .prepare(pair.clientId, control, `worker-${i}`, { ...plan, launchId: `attempt-${i}` })
          .close()
      }
      expect(() =>
        lifecycle.prepare(pair.clientId, control, 'fresh', { ...plan, launchId: 'attempt-0' })
      ).toThrow('worker_lifecycle_unavailable')
      expect(() =>
        lifecycle.prepare(pair.clientId, control, 'fresh', { ...plan, launchId: 'attempt-1024' })
      ).toThrow('worker_lifecycle_launch_capacity_exhausted')
    } finally {
      await lifecycle.dispose()
      control.destroy()
      stream.destroy()
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
    }
  }
)
