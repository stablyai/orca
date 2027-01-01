import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import {
  WSL_MOVE_TEXT_NOT_KEPT_DETAIL,
  type WslMovePreview
} from '#shared/wsl-move/wsl-move-driver-types'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import type { WslMovePresence } from './wsl-move-orchestrator-ports'
import { wslMoveKeepsFailing } from './wsl-move-orchestrator-failing'
import { WSL_MOVE_WINDOW_UNAVAILABLE } from './wsl-move-orchestrator-failures'
import { blocker, fakePorts, ready, type Fake } from './wsl-move-orchestrator.test-support'

const MIN = 60_000

describe('a move whose preview keeps failing', () => {
  let ports: Fake
  let orchestrator: WslMoveOrchestrator

  const reports = () =>
    vi
      .mocked(ports.track)
      .mock.calls.filter(([, , , event]) => event?.kind === 'backoff-over-a-day')

  beforeEach(() => {
    ports = fakePorts({ presence: () => 'away' })
    orchestrator = new WslMoveOrchestrator(ports)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
    vi.restoreAllMocks()
  })

  it('is reported once after a day, and again after it recovers', async () => {
    const failFor = async (hours: number) => {
      for (let step = 0; step < hours * 12; step++) {
        await ports.advance(5 * MIN)
      }
    }
    vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
    await orchestrator.trigger('Ubuntu', 'connect')
    await failFor(23)
    expect(reports()).toHaveLength(0)
    await failFor(72)
    expect(reports()).toHaveLength(1)
    vi.mocked(ports.preview).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_nothing_new'
    })
    await failFor(7)
    await orchestrator.trigger('Ubuntu', 'connect')
    await failFor(30)
    expect(reports()).toHaveLength(2)
  })

  it('is a failed try when its host was lost and committed nothing, three in all', async () => {
    let inDoubt = false
    vi.mocked(ports.unsettledMove).mockImplementation(() => (inDoubt ? 'in-doubt' : null))
    vi.mocked(ports.start).mockImplementation(async () => {
      inDoubt = true
      return { outcome: 'waiting-for-host', migrationId: 'm1', detail: '' }
    })
    vi.mocked(ports.settleMove).mockImplementation(async () => {
      inDoubt = false
      return null
    })
    for (const [i, wait] of [30 * MIN, 6 * 60 * MIN, 7 * 24 * 60 * MIN].entries()) {
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(ports.start).toHaveBeenCalledTimes(i + 1)
      // Back, but gone again while it is asked: the try still counts once it answers.
      vi.mocked(ports.settleMove).mockResolvedValueOnce({
        outcome: 'refused',
        code: 'wsl_move_already_in_flight',
        detail: 'unverifiable'
      })
      await orchestrator.trigger('Ubuntu', 'connect')
      await ports.advance(5 * MIN)
      expect(orchestrator.list()[0]?.attempts).toBe(i + 1)
      await ports.advance(wait - 1)
      await orchestrator.trigger('Ubuntu', 'connect')
      expect(ports.start).toHaveBeenCalledTimes(i + 1)
      ports.clock.now += 1
    }
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'parked', reason: 'attempts-exhausted' },
      notice: { kind: 'needs-attention' }
    })
  })

  it('is no failed try when the host it lost had committed it', async () => {
    vi.mocked(ports.start).mockResolvedValueOnce({
      outcome: 'waiting-for-host',
      migrationId: 'm1',
      detail: ''
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    ports.finishedMove = () => ({ migrationId: 'm1' })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(ports.start).toHaveBeenCalledTimes(2)
    expect(orchestrator.list()[0]?.attempts).toBe(0)
  })

  it('is reported with its reason, not when its notice is dismissed first', async () => {
    const kept: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'backoff', nextAttemptAt: 60 * MIN, reason: 'broken', retries: 20 },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      notice: { kind: 'moved', migrationId: 'earlier' }
    }
    orchestrator.dispose()
    ports.load = () => ({
      kind: 'readable',
      records: new Map([[wslMoveJournalKey(kept.distro), kept]]),
      unknownKeys: new Set()
    })
    orchestrator = new WslMoveOrchestrator(ports)
    const causes = () => reports().map(([, , cause]) => cause)

    await orchestrator.userAction('Ubuntu', 'notice-seen')
    expect(orchestrator.list()[0]?.notice).toBeUndefined()
    expect(causes()).toEqual([])
    vi.mocked(ports.preview).mockRejectedValue(new Error('broken'))
    ports.clock.now = 60 * MIN
    await orchestrator.trigger('Ubuntu', 'timer')
    expect(causes()).toEqual([expect.objectContaining({ outcome: 'reset', detail: 'broken' })])
  })

  // Without it an offline project stays unusable: this backoff never parks.
  it.each<[string, WslHostFailureReason, boolean]>([
    ['counts as failing for good, across restarts of the backoff', 'node_download', true],
    ['never does while the distro is stopped', 'distro_stopped', false]
  ])('%s', async (_name, reason, failsForGood) => {
    vi.mocked(ports.prepareHost).mockResolvedValue({ failed: reason, setupError: 'broken' })
    vi.mocked(ports.isHostReady).mockReturnValue(false)
    const keepsFailing = () => orchestrator.list().some(wslMoveKeepsFailing)
    for (const wait of [0, 5 * MIN, 30 * MIN]) {
      await ports.advance(wait)
      await orchestrator.trigger('Ubuntu', 'project-opened')
    }
    expect(keepsFailing()).toBe(false)
    await ports.advance(120 * MIN)
    await orchestrator.trigger('Ubuntu', 'project-opened')
    expect(keepsFailing()).toBe(failsForGood)
  })

  it('never does for unsaved text, also when the user is back as it could move', async () => {
    vi.mocked(ports.preview).mockResolvedValue({
      outcome: 'refused',
      code: 'wsl_move_scope_changed',
      detail: WSL_MOVE_TEXT_NOT_KEPT_DETAIL
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    for (let hour = 0; hour < 9; hour++) {
      await ports.advance(60 * MIN)
    }
    const waiting = orchestrator.list()[0]?.state
    expect(waiting?.kind === 'backoff' && waiting.retries).toBeGreaterThanOrEqual(4)
    let presence: WslMovePresence = 'away'
    ports.presence = () => presence
    vi.mocked(ports.preview).mockImplementation(async () => {
      presence = 'active'
      return ready('Ubuntu')
    })
    await ports.advance(6 * 60 * MIN)
    expect(presence).toBe('active')
    expect(orchestrator.list()[0]?.state.kind).toBe('backoff')
    expect(orchestrator.list().some(wslMoveKeepsFailing)).toBe(false)
  })

  it('starts counting again once the host answered', async () => {
    const lost = { failed: 'node_download' as const, setupError: 'broken' }
    vi.mocked(ports.isHostReady).mockReturnValue(false)
    vi.mocked(ports.preview).mockResolvedValue(ready('Ubuntu', [blocker]))
    for (let week = 0; week < 5; week++) {
      vi.mocked(ports.prepareHost).mockResolvedValueOnce(lost)
      await orchestrator.trigger('Ubuntu', 'project-opened')
      expect(orchestrator.list()[0]?.state.kind).toBe('backoff')
      expect(orchestrator.list().some(wslMoveKeepsFailing)).toBe(false)
      await ports.advance(7 * 24 * 60 * MIN)
      expect(orchestrator.list()[0]?.state.kind).toBe('deferred')
    }
  })

  it("starts counting again once the user's move dialog reached the host", async () => {
    const lost = { failed: 'node_download' as const, setupError: 'broken' }
    vi.mocked(ports.isHostReady).mockReturnValue(false)
    vi.mocked(ports.prepareHost).mockResolvedValue(lost)
    const tries = () => orchestrator.list()[0]?.failing?.tries
    await orchestrator.trigger('Ubuntu', 'project-opened')
    orchestrator.userPreviewed('Ubuntu', { outcome: 'refused', code: 'wsl_move_host_unavailable' })
    expect(tries()).toBe(1)
    orchestrator.userPreviewed('Ubuntu', ready('Ubuntu'))
    expect(tries()).toBe(0)
    expect(orchestrator.list()[0]?.state.kind).toBe('backoff')
  })

  // The bridge goes offline on it, so less than a check of everything left must not do.
  it('has passed only once a check got through for everything left', async () => {
    const passed = () => orchestrator.list()[0]?.failing?.passed
    const next = async (preview: WslMovePreview) => {
      vi.mocked(ports.preview).mockResolvedValueOnce(preview)
      await orchestrator.trigger('Ubuntu', 'connect')
      return passed()
    }
    const stopped = { failed: 'distro_stopped' as const, setupError: 'stopped' }
    vi.mocked(ports.prepareHost).mockResolvedValueOnce(stopped)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.failing?.tries).toBe(0)
    expect(passed()).toBeUndefined()
    const later = [{ kind: 'repo' as const, id: 'r2' }]
    expect(await next(Object.assign(ready('Ubuntu', [blocker]), { later }))).toBeUndefined()
    const code = 'wsl_move_terminals_blocked'
    expect(await next({ outcome: 'refused', code, blockers: [blocker] })).toBeUndefined()
    // Nothing holds for a terminal that is still starting, and it may never get there.
    expect(await next(ready('Ubuntu', [blocker]))).toBeUndefined()
    const lasting = { ...blocker, actions: ['skip-project' as const] }
    expect(await next(ready('Ubuntu', [lasting]))).toBe('check')
  })

  it('has passed a check whose start only waits, but not once a start failed', async () => {
    const failing = () => orchestrator.list()[0]?.failing
    vi.mocked(ports.preview).mockRejectedValueOnce(new Error('broken'))
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(failing()).toMatchObject({ tries: 1, checks: true })
    vi.mocked(ports.start).mockRejectedValueOnce(new Error(WSL_MOVE_WINDOW_UNAVAILABLE))
    await ports.advance(5 * MIN)
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(failing()).toMatchObject({ tries: 0, passed: 'check' })
    vi.mocked(ports.start).mockRejectedValue(new Error('broken'))
    for (const tries of [1, 2]) {
      await ports.advance(60 * MIN)
      expect(failing()?.tries).toBeGreaterThanOrEqual(tries)
      expect(failing()?.passed).toBeUndefined()
      expect(failing()?.checks).toBeUndefined()
    }
  })

  // A drive Windows didn't answer for, or a project added meanwhile: Orca's own result names neither.
  it('has moved only once no project is left, whatever the move itself says', async () => {
    let isLeft = true
    ports.leavesProjects = () => isLeft
    vi.mocked(ports.start).mockRejectedValueOnce(new Error('broken'))
    await orchestrator.trigger('Ubuntu', 'connect')
    await ports.advance(5 * MIN)
    expect(orchestrator.list()[0]).toMatchObject({ state: { kind: 'done' }, failing: { tries: 0 } })
    expect(orchestrator.list()[0]?.failing?.passed).toBeUndefined()
    isLeft = false
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(orchestrator.list()[0]?.failing?.passed).toBe('move')
  })

  // At the computer Orca never checks further, so old failed set-ups would add up to "for good".
  it.each<[string, boolean, number]>([
    ['forgets failed set-ups', false, 0],
    // One broken move, then a set-up failed by the timer and one by the opened project.
    ['keeps what failed on a ready host', true, 3]
  ])('%s once the host is ready while the user is present', async (_name, broken, left) => {
    let presence: WslMovePresence = 'away'
    ports.presence = () => presence
    const tries = () => orchestrator.list()[0]?.failing?.tries
    if (broken) {
      vi.mocked(ports.preview).mockRejectedValueOnce(new Error('broken'))
      await orchestrator.trigger('Ubuntu', 'connect')
      await ports.advance(5 * MIN - 1)
    }
    vi.mocked(ports.isHostReady).mockReturnValue(false)
    vi.mocked(ports.prepareHost).mockResolvedValue({
      failed: 'node_download',
      setupError: 'broken'
    })
    await ports.advance(1)
    await orchestrator.trigger('Ubuntu', 'project-opened')
    expect(tries()).toBeGreaterThan(0)
    presence = 'active'
    vi.mocked(ports.isHostReady).mockReturnValue(true)
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(tries()).toBe(left)
  })
})
