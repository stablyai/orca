// A move that waits (for busy work, or to retry a failure) is checked again until it runs, never
// sooner because of what the check itself did, and never against the user's own disconnect.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveStartResult } from './wsl-move-orchestrator-ports'
import { blocker, ready, stateOf } from './wsl-move-orchestrator.test-support'
import { stage2Harness, type Stage2Harness } from './wsl-move-orchestrator-stage2.test-support'

const MINUTE = 60_000

describe('a waiting move', () => {
  let h: Stage2Harness

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h = stage2Harness()
    await h.switchOn()
  })
  afterEach(async () => {
    await h.dispose()
    vi.restoreAllMocks()
  })

  const goIdle = (): void => {
    h.hostReady = false
    h.connect.mockClear()
  }

  it('waits half an hour after a refusal that already paused the terminals', async () => {
    const refused: WslMoveStartResult = {
      outcome: 'refused',
      code: 'wsl_move_terminals_blocked',
      blockers: [blocker],
      paused: true
    }
    vi.mocked(h.ports.start).mockResolvedValue(refused)
    await h.orchestrator().trigger('Ubuntu', 'connect')
    for (let minute = 1; minute < 30; minute++) {
      await h.ports.advance(MINUTE)
    }
    expect(h.ports.start).toHaveBeenCalledTimes(1)
    await h.ports.advance(MINUTE)
    expect(h.ports.start).toHaveBeenCalledTimes(2)
    await h.ports.advance(29 * MINUTE)
    expect(h.ports.start).toHaveBeenCalledTimes(2)
  })

  it('looks again only half an hour after a check that found the distro stopped', async () => {
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu', [blocker]))
    await h.orchestrator().trigger('Ubuntu', 'connect')
    goIdle()
    h.running = []
    vi.mocked(h.ports.prepareHost).mockClear()
    await h.ports.advance(MINUTE)
    expect(h.ports.prepareHost).toHaveBeenCalledTimes(1)
    for (let minute = 1; minute < 30; minute++) {
      await h.ports.advance(MINUTE)
    }
    expect(h.ports.prepareHost).toHaveBeenCalledTimes(1)
    await h.ports.advance(MINUTE)
    expect(h.ports.prepareHost).toHaveBeenCalledTimes(2)
    expect(h.connect).not.toHaveBeenCalled()
  })

  it('goes on once automatic moves are turned off and on again', async () => {
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu', [blocker]))
    await h.orchestrator().trigger('Ubuntu', 'connect')
    h.ports.autoMoveEnabled = () => false
    await h.ports.advance(MINUTE)
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu'))
    h.ports.autoMoveEnabled = () => true
    h.orchestrator().resumeWaits()
    await h.ports.advance(MINUTE)
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({ kind: 'done' })
  })

  it('keeps lengthening its checks though each one connects an idle host', async () => {
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu', [blocker]))
    // A host reaching ready is a wake, as the host statuses report it.
    h.connect.mockImplementation(async () => {
      h.hostReady = true
      void h.orchestrator().trigger('Ubuntu', 'connect')
    })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    for (const wait of [1, 5]) {
      goIdle()
      await h.ports.advance(wait * MINUTE)
      expect(h.connect).toHaveBeenCalledTimes(1)
    }
    vi.mocked(h.ports.preview).mockClear()
    await h.ports.advance(29 * MINUTE)
    expect(h.ports.preview).not.toHaveBeenCalled()
    await h.ports.advance(MINUTE)
    expect(h.ports.preview).toHaveBeenCalledTimes(1)
  })

  it('still runs a project opened while its check connects the host', async () => {
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu', [blocker]))
    await h.orchestrator().trigger('Ubuntu', 'connect')
    goIdle()
    h.connect.mockImplementation(async () => {
      h.hostReady = true
      void h.orchestrator().trigger('Ubuntu', 'project-opened')
      void h.orchestrator().trigger('Ubuntu', 'connect')
    })
    vi.mocked(h.ports.preview).mockClear()
    await h.ports.advance(MINUTE)
    expect(h.ports.preview).toHaveBeenCalledTimes(2)
  })

  it('leaves a host the user disconnected alone, and goes on once they connect it', async () => {
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu', [blocker]))
    await h.orchestrator().trigger('Ubuntu', 'connect')
    goIdle()
    h.keptDisconnected = true
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu'))
    await h.ports.advance(MINUTE)
    expect(h.connect).not.toHaveBeenCalled()
    expect(h.ports.start).not.toHaveBeenCalled()
    h.keptDisconnected = false
    await h.ports.advance(30 * MINUTE)
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({ kind: 'done' })
  })

  it('retries a failed move though its host went idle, never booting a stopped distro', async () => {
    vi.mocked(h.ports.start).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_host_unavailable'
    })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({ kind: 'backoff' })
    expect(h.ports.prepareHost).toHaveBeenLastCalledWith('Ubuntu', expect.any(Function), false)
    goIdle()
    h.running = []
    await h.ports.advance(5 * MINUTE)
    expect(h.connect).not.toHaveBeenCalled()
    // Nobody acted: the host's own connect-at-launch choice holds.
    expect(h.ports.prepareHost).toHaveBeenLastCalledWith('Ubuntu', expect.any(Function), true)
    h.running = ['Ubuntu']
    await h.ports.advance(30 * MINUTE)
    expect(h.connect.mock.calls).toEqual([['Ubuntu', { noBoot: true, background: true }]])
    expect(h.orchestrator().list()[0]).toMatchObject({ state: { kind: 'done' }, attempts: 0 })
  })
})
