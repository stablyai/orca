/**
 * Stage 2 is on only while the remote policy says so: what turns it on (the new field, confirmed
 * by this run's download, for this install's bucket) and every way it turns off without a release.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { moved, ready } from './wsl-move-orchestrator.test-support'
import {
  WAKES,
  stage2Harness,
  type Download,
  type Stage2Harness
} from './wsl-move-orchestrator-stage2.test-support'

// A fixed percent keeps an install outside the rollout to test with.
vi.mock('../../../../shared/wsl-move/wsl-move-rollout-stage', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT: 50
}))

const ON = { policy: { autoMoveStage2Hardened: true }, revision: 1 } as const

describe('the Stage 2 kill switch', () => {
  let h: Stage2Harness

  const wakeAll = async (): Promise<void> => {
    for (const wake of WAKES) {
      await h.orchestrator().trigger('Ubuntu', wake)
    }
  }

  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h = stage2Harness()
  })
  afterEach(async () => {
    await h.dispose()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it.each([
    ['no cached policy', null],
    ['autoMoveStage2Hardened false', { autoMoveStage2Hardened: false }],
    ['autoMoveStage2Hardened absent', {}],
    ['a block', { wslHosts: 'block', autoMoveStage2Hardened: true }],
    // Builds up to v1.4.304 obey `autoMove` and can boot a stopping distro: it is never read here.
    ['only the legacy autoMove', { autoMove: true }],
    // v1.4.305–v1.4.309 obey `autoMoveStage2` without the Stage 2 hardening: never read here either.
    ['only the unhardened autoMoveStage2', { autoMoveStage2: true }],
    [
      'autoMoveStage2 on, the new field off',
      { autoMoveStage2: true, autoMoveStage2Hardened: false }
    ]
  ] as const)('moves nothing with %s, cached and downloaded', async (_name, fields) => {
    await h.launch(fields)
    if (fields) {
      await h.download({ policy: fields, revision: 1 })
    }
    await wakeAll()
    expect(h.ports.prepareHost).not.toHaveBeenCalled()
    h.expectNoMove()
  })

  it("waits for this run's download before moving, so a launch never races a kill switch", async () => {
    await h.launch({ autoMoveStage2Hardened: true })
    await wakeAll()
    h.expectNoMove()
    await h.download(ON)
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(h.ports.start).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Download]>([
    ['offline', { error: true }],
    ['unpublished (404)', { status: 404 }],
    ['a server error', { status: 503 }]
  ])('never trusts the cache alone when the download fails (%s)', async (_name, failure) => {
    await h.launch({ autoMoveStage2Hardened: true })
    await h.download(failure)
    await h.download(failure)
    await wakeAll()
    h.expectNoMove()
  })

  it.each([
    ['at the cached revision', 5],
    ['at an older, replayed revision', 4]
  ])('turns off on a downloaded kill switch %s', async (_name, revision) => {
    await h.launch({ autoMoveStage2Hardened: true }, 5)
    await h.download({ policy: { autoMoveStage2Hardened: false }, revision })
    await wakeAll()
    h.expectNoMove()
  })

  it('refuses at the point of no return when the switch turns off during the preview', async () => {
    const ran: string[] = []
    // As the wiring's port does: it asks stillWanted just before the driver claims the run.
    vi.mocked(h.ports.start).mockImplementation(
      async (_distro, stillWanted, _fromPreview, initiator): Promise<WslMoveResult> => {
        if (!stillWanted()) {
          return { outcome: 'refused', code: 'wsl_move_cancelled' }
        }
        ran.push(initiator)
        return moved
      }
    )
    vi.mocked(h.ports.preview).mockImplementation(async (distro) => {
      await h.download({ policy: { autoMoveStage2Hardened: false }, revision: 2 })
      return ready(distro)
    })
    await h.switchOn()
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(h.ports.start).toHaveBeenCalledTimes(1)
    expect(ran).toEqual([])
    // Orca's own cancel parks it as not-now with no answer: no automatic retry once Stage 2 is
    // back on, and the prompt asks again once the park lapses (the safe side).
    const record = h
      .orchestrator()
      .list()
      .find((r) => r.distro === 'Ubuntu')
    expect(record?.state).toMatchObject({ kind: 'parked', reason: 'not-now' })
    expect(record?.answer ?? null).toBeNull()
    // The user's own Move passes the same check.
    await h.orchestrator().userAction('Ubuntu', 'retry')
    await h.orchestrator().whenIdle()
    expect(ran).toEqual(['user'])
  })
})
