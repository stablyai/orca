/**
 * A bridge-only distro (no host up yet) only ever gets a project-opened wake, sent by a user at
 * the computer. Its move then waits, and the re-check readies the host once the user steps away,
 * with the real host readiness check: only while the distro is already running, never booting it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stateOf } from './wsl-move-orchestrator.test-support'
import { stage2Harness, type Stage2Harness } from './wsl-move-orchestrator-stage2.test-support'
import { WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS } from './wsl-move-orchestrator-away'

// A fixed percent keeps an install outside the rollout to test with.
vi.mock('../../../../shared/wsl-move/wsl-move-rollout-stage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT: 50
}))

describe('a bridge-only distro opened while the user is at the computer', () => {
  let h: Stage2Harness
  let away: boolean

  beforeEach(async () => {
    vi.unstubAllEnvs()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h = stage2Harness()
    await h.switchOn()
    away = false
    h.ports.presence = vi.fn(() => (away ? 'away' : 'active'))
    h.hostReady = false
  })
  afterEach(async () => {
    await h.dispose()
    vi.restoreAllMocks()
  })

  it('moves once the user steps away while the distro runs', async () => {
    await h.orchestrator().trigger('Ubuntu', 'project-opened')
    expect(h.connect).not.toHaveBeenCalled()
    away = true
    await h.ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await h.orchestrator().whenIdle()
    expect(h.connect).toHaveBeenCalledWith('Ubuntu', { noBoot: true, background: true })
    expect(h.ports.start).toHaveBeenCalledTimes(1)
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
  })

  it('boots nothing once the distro has stopped, and waits for the next wake', async () => {
    await h.orchestrator().trigger('Ubuntu', 'project-opened')
    h.running = []
    away = true
    await h.ports.advance(WSL_MOVE_ORCHESTRATOR_AWAY_RECHECK_MS)
    await h.ports.advance(24 * 60 * 60_000)
    await h.orchestrator().whenIdle()
    expect(h.connect).not.toHaveBeenCalled()
    expect(h.add).not.toHaveBeenCalled()
    h.expectNoMove()
    expect(h.ports.timers.filter((timer) => !timer.cancelled)).toHaveLength(0)
  })
})
