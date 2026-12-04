import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import {
  disconnectDaemon,
  listLiveDaemonPtyIdsAmong,
  replaceDaemonProvider
} from './daemon-provider-state'

afterEach(async () => {
  await disconnectDaemon()
  vi.restoreAllMocks()
})

/** A generation that answers reads from the terminals it hosts, without a daemon behind it. */
function generation(protocolVersion: number, hosted: string[]) {
  const adapter = new DaemonPtyAdapter({
    socketPath: '/unused',
    tokenPath: '/unused',
    protocolVersion
  })
  const live = new Set(hosted)
  const reads = vi
    .spyOn(adapter, 'listProcesses')
    .mockImplementation(async (opts) =>
      [...live]
        .filter((id) => !opts?.ptyIds || opts.ptyIds.includes(id))
        .map((id) => ({ id, incarnationId: `${id}-run`, cwd: '', title: '' }))
    )
  return { adapter, live, reads }
}

// Guards the #55805 perf-scan finding: a one-terminal liveness check asked every daemon
// generation, so a kept older daemon answered (with its whole inventory) for terminals it never hosted.
describe('asking whether one terminal is live', () => {
  it('asks only the generation that hosts it', async () => {
    const current = generation(PROTOCOL_VERSION, ['new-pty'])
    const older = generation(PROTOCOL_VERSION - 1, ['old-pty'])
    const router = new DaemonPtyRouter({ current: current.adapter, legacy: [older.adapter] })
    replaceDaemonProvider(router)
    // The router learns which generation hosts which terminal from one ordinary inventory.
    await router.listProcesses()
    const before = {
      current: current.reads.mock.calls.length,
      older: older.reads.mock.calls.length
    }

    await expect(listLiveDaemonPtyIdsAmong(['new-pty'])).resolves.toEqual(['new-pty'])

    expect(current.reads.mock.calls.length - before.current).toBe(1)
    expect(older.reads.mock.calls.length - before.older).toBe(0)
  })

  it('answers that a terminal which has exited is not live, and null when its generation cannot answer', async () => {
    const current = generation(PROTOCOL_VERSION, ['new-pty'])
    const router = new DaemonPtyRouter({ current: current.adapter, legacy: [] })
    replaceDaemonProvider(router)
    await router.listProcesses()

    current.live.delete('new-pty')
    await expect(listLiveDaemonPtyIdsAmong(['new-pty'])).resolves.toEqual([])

    current.reads.mockRejectedValue(new Error('daemon unreachable'))
    await expect(listLiveDaemonPtyIdsAmong(['new-pty'])).resolves.toBeNull()
  })
})
