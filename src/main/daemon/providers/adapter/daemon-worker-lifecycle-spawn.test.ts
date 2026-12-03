import { expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import type { WorkerLifecyclePtyLaunch } from '../../../pty/worker-lifecycle/worker-lifecycle-pty-contract'

class RetiredAdapter extends DaemonPtyAdapter {
  retireAdmission(): void {
    this.idleRetirementAdmissionClosed = true
  }
}

it.skipIf(process.platform !== 'darwin')(
  'waits for authenticated capability and rejects connection failure instead of selecting unsupported',
  async () => {
    class ConnectingAdapter extends DaemonPtyAdapter {
      readonly connection = Promise.withResolvers<void>()
      private connected = false

      constructor() {
        super({ socketPath: '/unused', tokenPath: '/unused-token' })
        vi.spyOn(this.client, 'isConnected').mockImplementation(() => this.connected)
        vi.spyOn(this.client, 'getDaemonIdentity').mockImplementation(() =>
          this.connected
            ? { pid: 1, startedAtMs: 1, launchNonce: 'connected', workerLifecycle: true }
            : null
        )
      }

      protected override async ensureConnected(): Promise<void> {
        await this.connection.promise
        this.connected = true
      }
    }
    for (const fail of [false, true]) {
      const adapter = new ConnectingAdapter()
      try {
        let settled = false
        const capability = Promise.resolve(adapter.supportsWorkerLifecycle())
          .then(
            (value) => ({ value, error: null }),
            (error: Error) => ({ value: null, error: error.message })
          )
          .finally(() => {
            settled = true
          })
        await Promise.resolve()
        await Promise.resolve()
        expect(settled).toBe(false)
        if (fail) {
          adapter.connection.reject(new Error('connection unavailable'))
        } else {
          adapter.connection.resolve()
        }
        expect(await capability).toEqual(
          fail ? { value: null, error: 'connection unavailable' } : { value: true, error: null }
        )
      } finally {
        adapter.dispose()
        vi.restoreAllMocks()
      }
    }
  }
)

it('closes a selected launch before connection admission and preserves the original failure', async () => {
  const adapter = new RetiredAdapter({ socketPath: '/unused', tokenPath: '/unused-token' })
  adapter.retireAdmission()
  const revoked = new AbortController()
  const launch: WorkerLifecyclePtyLaunch = {
    plan: {
      launchId: 'launch',
      helperPath: '/app/helper',
      socketRoot: '/app/private',
      codexNativePath: '/bin/codex',
      launcherPaths: []
    },
    attach() {
      throw new Error('No transport should be reached')
    },
    onEvent() {},
    onClosed() {
      revoked.abort()
      throw new Error('Observer failure must not replace the admission error')
    }
  }
  try {
    await expect(
      adapter.spawn({
        sessionId: 'worker',
        cols: 80,
        rows: 24,
        isNewSession: true,
        workerLifecycle: launch
      })
    ).rejects.toThrow('Terminal daemon is decommissioning')
    expect(revoked.signal.aborted).toBe(true)
  } finally {
    adapter.dispose()
  }
})
