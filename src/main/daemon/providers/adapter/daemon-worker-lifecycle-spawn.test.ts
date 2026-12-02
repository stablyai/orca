import { expect, it } from 'vitest'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import type { WorkerLifecyclePtyLaunch } from '../../../pty/worker-lifecycle/worker-lifecycle-pty-contract'

class RetiredAdapter extends DaemonPtyAdapter {
  retireAdmission(): void {
    this.idleRetirementAdmissionClosed = true
  }
}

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
