import { expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { shutdownProviderAndDetectExit } from '../../../ipc/pty/provider/shutdown-detect'
import { ptyIncarnationById } from '../../../ipc/pty/provider/ownership-state'

const id = 'restored'

class ReconnectingAdapter extends DaemonPtyAdapter {
  readonly connected = Promise.withResolvers<void>()

  protected override ensureConnected(): Promise<void> {
    return this.connected.promise
  }

  simulateDaemon() {
    let live = 'A'
    this.activeSessionIds.add(id)
    this.sessionIncarnations.set(id, live)
    vi.spyOn(this.client, 'request').mockImplementation(async (_, payload) => {
      if (
        typeof payload === 'object' &&
        payload &&
        'expectedIncarnationId' in payload &&
        payload.expectedIncarnationId !== live
      ) {
        return { outcome: 'refused', reason: 'replaced' }
      }
      live = ''
      return { outcome: 'ended' }
    })
    return {
      replace: () => {
        live = 'B'
      },
      live: () => live
    }
  }
}

it.each([50, 74])(
  'never retires a successor across reconnect on protocol %i',
  async (protocolVersion) => {
    const adapter = new ReconnectingAdapter({
      socketPath: 'unused',
      tokenPath: 'unused',
      protocolVersion
    })
    const daemon = adapter.simulateDaemon()
    ptyIncarnationById.set(id, 'A')
    try {
      const stop = shutdownProviderAndDetectExit(adapter, id, { immediate: true })
      daemon.replace()
      ptyIncarnationById.set(id, 'B')
      adapter.connected.resolve()
      await expect(stop).rejects.toThrow('owner could not be verified')
      expect(daemon.live()).toBe('B')
      expect(adapter.hasPty(id)).toBe(true)
    } finally {
      ptyIncarnationById.delete(id)
      adapter.dispose()
    }
  }
)

it('refuses a graceful fenced close on a force-only daemon', async () => {
  const adapter = new ReconnectingAdapter({
    socketPath: 'unused',
    tokenPath: 'unused',
    protocolVersion: 74
  })
  const daemon = adapter.simulateDaemon()
  adapter.connected.resolve()
  try {
    await expect(
      adapter.shutdown(id, { immediate: false, expectedIncarnationId: 'A' })
    ).rejects.toThrow('owner could not be verified')
    expect(daemon.live()).toBe('A')
  } finally {
    adapter.dispose()
  }
})
