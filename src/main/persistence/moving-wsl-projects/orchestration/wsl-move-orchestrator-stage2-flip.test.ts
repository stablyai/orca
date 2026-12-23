/**
 * The rules Stage 2 relies on once the remote policy turns it on: who is moved, who never is, and
 * that busy or stopped distros are left alone. The kill switch cases are in the sibling
 * `wsl-move-orchestrator-stage2-kill-switch.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WslMoveBlockerKind,
  WslMovePreview
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import { ready, stateOf } from './wsl-move-orchestrator.test-support'
import {
  WAKES,
  stage2Harness,
  type Stage2Harness
} from './wsl-move-orchestrator-stage2.test-support'
import {
  WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
  WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS
} from './wsl-move-orchestrator-transitions'

// A fixed percent keeps an install outside the rollout to test with.
vi.mock('../../../../shared/wsl-move/wsl-move-rollout-stage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT: 50
}))

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const wakeAllOf = async (h: Stage2Harness): Promise<void> => {
  for (const wake of WAKES) {
    await h.orchestrator().trigger('Ubuntu', wake)
  }
}

describe('the Stage 2 flip', () => {
  let h: Stage2Harness

  beforeEach(async () => {
    vi.unstubAllEnvs()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h = stage2Harness()
    await h.switchOn()
  })
  afterEach(async () => {
    await h.dispose()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it.each(WAKES)('moves a never-answered distro on a %s wake', async (wake) => {
    await h.orchestrator().trigger('Ubuntu', wake)
    // Connected without booting, and the move counts as Orca's own, not the user's.
    expect(h.connect).toHaveBeenCalledWith('Ubuntu', { noBoot: true, background: true })
    expect(vi.mocked(h.ports.start).mock.calls.map((call) => call[3])).toEqual(['auto'])
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
  })

  it("never moves a distro the user said Don't ask again for", async () => {
    await h.orchestrator().userAction('Ubuntu', 'decline')
    h.ports.clock.now += WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS * 10
    for (const wake of WAKES) {
      await h.orchestrator().trigger('Ubuntu', wake)
    }
    h.expectNoMove()
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({
      kind: 'parked',
      reason: 'declined'
    })
  })

  it.each([
    ["Don't ask again", { choice: 'not-asked' }],
    ['lapsed Not now', { choice: 'not-now', until: 1 }]
  ] as const)(
    'never moves a distro whose answer (%s) outlived its parked state',
    async (_name, answer) => {
      // A Restore leaves the record pending; only the kept answer says the user answered.
      h.restartWith(h.saved({ kind: 'pending' }, answer))
      for (const wake of WAKES) {
        await h.orchestrator().trigger('Ubuntu', wake)
      }
      h.expectNoMove()
    }
  )

  it.each([
    ['declined by a Remove or a release', { kind: 'parked', reason: 'declined' }],
    // Orca's own cancel parks as not-now with no answer; only the park keeps it.
    ["parked not-now by Orca's own cancel", { kind: 'parked', reason: 'not-now', until: 1 }]
  ] as const)('never moves a distro %s, with no prompt answer', async (_name, state) => {
    // A new build is what frees other parked states.
    h.restartWith({ ...h.saved(state, null), appVersion: '1.0.0' })
    for (const wake of WAKES) {
      await h.orchestrator().trigger('Ubuntu', wake)
    }
    h.expectNoMove()
  })

  it('retries an export-incomplete park once on a new build, never on the same one', async () => {
    h.restartWith(h.saved({ kind: 'parked', reason: 'export-incomplete' }, null))
    await wakeAllOf(h)
    h.expectNoMove()
    h.restartWith({
      ...h.saved({ kind: 'parked', reason: 'export-incomplete' }, null),
      appVersion: '1.0.0'
    })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(h.ports.start).toHaveBeenCalledTimes(1)
  })

  it.each<[string, WslMovePreview]>([
    ['parks again', { outcome: 'refused', code: 'wsl_move_export_incomplete', reasons: [] }],
    [
      'is deferred',
      ready('Ubuntu', [{ kind: 'automation-running', ids: ['run-1'], actions: ['wait'] }])
    ]
  ])("spends a new build's one export-incomplete retry, whatever it %s", async (_name, preview) => {
    vi.mocked(h.ports.preview).mockResolvedValue(preview)
    h.restartWith({
      ...h.saved({ kind: 'parked', reason: 'export-incomplete' }, null),
      appVersion: '1.0.0'
    })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    if (stateOf(h.orchestrator(), 'Ubuntu')?.kind !== 'parked') {
      // A deferral that later parks again is still this build's one retry.
      vi.mocked(h.ports.preview).mockResolvedValue({
        outcome: 'refused',
        code: 'wsl_move_export_incomplete',
        reasons: []
      })
      await h.orchestrator().trigger('Ubuntu', 'connect')
    }
    const previews = vi.mocked(h.ports.preview).mock.calls.length
    expect(previews).toBeGreaterThan(0)
    await h.orchestrator().trigger('Ubuntu', 'connect')
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(vi.mocked(h.ports.preview).mock.calls.length).toBe(previews)
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({
      kind: 'parked',
      reason: 'export-incomplete'
    })
    expect(h.ports.start).not.toHaveBeenCalled()
  })

  it('never re-arms an exhausted park on a new build', async () => {
    h.restartWith({
      ...h.saved({ kind: 'parked', reason: 'attempts-exhausted' }, null),
      attempts: WSL_MOVE_ORCHESTRATOR_MAX_ATTEMPTS,
      appVersion: '1.0.0'
    })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    h.expectNoMove()
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({ reason: 'attempts-exhausted' })
  })

  it('waits on an automation run that started after the preview, then moves once it ends', async () => {
    vi.mocked(h.ports.start).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'wsl_move_terminals_blocked',
      blockers: [{ kind: 'automation-running', ids: ['run-1'], actions: ['wait', 'skip-project'] }]
    })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({ kind: 'deferred' })
    await h.ports.advance(DAY)
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
  })

  it('asks again after a lapsed Not now, and never moves on its own', async () => {
    await h.orchestrator().userAction('Ubuntu', 'not-now')
    h.ports.clock.now += WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS + 1
    for (const wake of WAKES) {
      await h.orchestrator().trigger('Ubuntu', wake)
    }
    await h.ports.advance(WSL_MOVE_ORCHESTRATOR_NOT_NOW_MS)
    h.expectNoMove()
    // A lapsed Not now park is what the prompt's eligibility reads as "ask again".
    const state = stateOf(h.orchestrator(), 'Ubuntu')
    expect(state).toMatchObject({ kind: 'parked', reason: 'not-now' })
    expect(state?.kind === 'parked' && state.until! <= h.ports.clock.now).toBe(true)
  })

  it.each<WslMoveBlockerKind>([
    'agent-working',
    'process-running',
    'automation-running',
    'dispatch-running'
  ])('waits on %s instead of moving, through every timer re-check', async (kind) => {
    const busy = ready('Ubuntu', [{ kind, ids: ['x'], actions: ['wait'] }])
    vi.mocked(h.ports.preview).mockResolvedValue(busy)
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(stateOf(h.orchestrator(), 'Ubuntu')).toMatchObject({ kind: 'deferred' })
    for (let i = 0; i < 10; i++) {
      await h.ports.advance(DAY)
    }
    expect(h.ports.preview).toHaveBeenCalled()
    expect(h.ports.start).not.toHaveBeenCalled()
  })

  it('never boots or connects a stopped distro (E9), and moves only once the user starts it', async () => {
    h.running = []
    for (const wake of WAKES) {
      await h.orchestrator().trigger('Ubuntu', wake)
    }
    await h.ports.advance(DAY)
    expect(h.connect).not.toHaveBeenCalled()
    expect(h.add).not.toHaveBeenCalled()
    h.expectNoMove()
    // The user started the distro themselves: the next wake may connect and move.
    h.running = ['Ubuntu']
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(h.connect).toHaveBeenCalledWith('Ubuntu', { noBoot: true, background: true })
    expect(h.ports.start).toHaveBeenCalledTimes(1)
  })

  it('moves on a timer once a long turn ends, though the host went idle meanwhile', async () => {
    const busy = ready('Ubuntu', [{ kind: 'agent-working', ids: ['x'], actions: ['wait'] }])
    vi.mocked(h.ports.preview).mockResolvedValue(busy)
    await h.orchestrator().trigger('Ubuntu', 'connect')
    await h.ports.advance(MINUTE)
    await h.ports.advance(5 * MINUTE)
    // Past the last step of the series, and with the distro stopped at one check.
    await h.ports.advance(30 * MINUTE)
    h.hostReady = false
    h.running = []
    h.connect.mockClear()
    await h.ports.advance(30 * MINUTE)
    expect(h.connect).not.toHaveBeenCalled()
    h.running = ['Ubuntu']
    vi.mocked(h.ports.preview).mockResolvedValue(ready('Ubuntu'))
    await h.ports.advance(30 * MINUTE)
    expect(h.connect.mock.calls).toEqual([['Ubuntu', { noBoot: true, background: true }]])
    expect(vi.mocked(h.ports.start)).toHaveBeenCalledTimes(1)
    expect(h.orchestrator().list()[0]).toMatchObject({ state: { kind: 'done' }, attempts: 0 })
  })
})
