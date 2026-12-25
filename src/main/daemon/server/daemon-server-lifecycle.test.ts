import { afterEach, expect, it, vi } from 'vitest'
import * as jobs from '../../windows/windows-pty-job'
import * as inspection from '../endpoint/identity/daemon-process-inspection'
import type { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import { createDaemonShutdownDeadline } from '../launch/daemon-shutdown-deadline'
import { createNoopDaemonFileLog } from '../observability/daemon-file-log'
import { DaemonServerLifecycle } from './daemon-server-lifecycle'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(['idle', 'rpc', 'signal'])(
  'holds %s shutdown until the Windows job releases or the adopted host exits',
  async (path) => {
    vi.useFakeTimers()
    const release = vi.spyOn(jobs, 'releaseHostProcessKillOnCloseJob').mockReturnValue(false)
    const liveness = vi
      .spyOn(inspection, 'inspectProcessLiveness')
      .mockReturnValue({ status: 'unverifiable', reason: 'unavailable' })
    let exits = 0
    const exit = () => {
      exits++
    }
    const log = createNoopDaemonFileLog()
    const deadline = createDaemonShutdownDeadline(log, () => null, exit)
    const lifecycle = new DaemonServerLifecycle({
      protocolVersion: 73,
      initialAdoptionTimeoutMs: 1000,
      clock: { now: Date.now, setTimeout, clearTimeout: () => {} },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: shutdown only unlinks owned endpoint artifacts.
      endpoint: { unlinkOwnedArtifacts: () => {} } as DaemonEndpointLifecycle,
      log,
      isIdle: () => true,
      disposeResources: async () => {},
      onIdleShutdown: exit,
      onRpcShutdown: exit,
      onShutdownRequested: deadline.start,
      onParkWithoutExit: deadline.cancel
    })
    lifecycle.protectAdoptedHost(123)
    if (path === 'idle') {
      lifecycle.onEndpointOwnershipLost()
    } else if (path === 'rpc') {
      lifecycle.finishRpcShutdownWithoutReply(lifecycle.beginOrdinaryShutdownFence())
    } else {
      void lifecycle.shutdown().then(exit)
    }
    await vi.advanceTimersByTimeAsync(10_000)
    expect(exits).toBe(0)
    if (path === 'signal') {
      liveness.mockImplementation((pid) => ({ status: pid === 123 ? 'exited' : 'live' }))
    } else {
      release.mockReturnValue(true)
    }
    await vi.advanceTimersByTimeAsync(5000)
    expect(exits).toBe(1)
  }
)
