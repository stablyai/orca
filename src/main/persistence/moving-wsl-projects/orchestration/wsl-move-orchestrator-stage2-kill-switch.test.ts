/**
 * Stage 2 is on only while the remote policy says so: what turns it on (the new field, confirmed
 * by this run's download, for this install's bucket) and every way it turns off without a release.
 */
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { wslMoveAutoMoveBucket } from '../../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { moved, ready } from './wsl-move-orchestrator.test-support'
import { configureWslHostsGateFromDisk } from '../../../wsl/host-lifecycle/wsl-host-gate-startup'
import { wslHostsPolicyCacheFileName } from '../../../wsl/host-lifecycle/wsl-hosts-policy-live-update'
import {
  APP_VERSION,
  INSTALL,
  WAKES,
  stage2Harness,
  type Download,
  type Stage2Harness
} from './wsl-move-orchestrator-stage2.test-support'
import { PACKAGED } from '../../../wsl/host-lifecycle/wsl-move-auto-move-install.test-support'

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

  it('moves an install inside a percent rollout and leaves one outside it alone', async () => {
    const bucket = wslMoveAutoMoveBucket(INSTALL)!
    await h.launch({ autoMoveStage2Hardened: bucket + 1 })
    await h.download({ policy: { autoMoveStage2Hardened: bucket + 1 }, revision: 1 })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(h.ports.start).toHaveBeenCalledTimes(1)
  })

  it('leaves an install just outside a percent rollout alone', async () => {
    const bucket = wslMoveAutoMoveBucket(INSTALL)!
    await h.launch({ autoMoveStage2Hardened: bucket })
    await h.download({ policy: { autoMoveStage2Hardened: bucket }, revision: 1 })
    await wakeAll()
    h.expectNoMove()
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

  it('moves nothing when the launch environment closed the gate', async () => {
    vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', '0')
    await h.launch({ autoMoveStage2Hardened: true })
    await h.download(ON)
    await wakeAll()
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

  it('turns off for the run on an unreadable download, and a later good one does not restore it', async () => {
    await h.launch({ autoMoveStage2Hardened: true })
    await h.download(ON)
    // A kill switch published with a typo.
    await h.download({
      text: '{"version":1,"revision":2,"wslHosts":"allow","autoMoveStage2Hardened":fal'
    })
    await wakeAll()
    await h.download({ policy: { autoMoveStage2Hardened: true }, revision: 3 })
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

  it('turns off on a download that sets only the unhardened autoMoveStage2', async () => {
    await h.launch({ autoMoveStage2Hardened: true })
    await h.download({ policy: { autoMoveStage2: true }, revision: 2 })
    await wakeAll()
    h.expectNoMove()
  })

  it('turns on once a good download follows an unreachable one', async () => {
    await h.launch({ autoMoveStage2Hardened: true })
    await h.download({ error: true })
    await h.download(ON)
    await h.orchestrator().trigger('Ubuntu', 'connect')
    expect(h.ports.start).toHaveBeenCalledTimes(1)
  })

  describe('the QA override', () => {
    const PRERELEASE = '1.4.305-rc.1'
    const launchWith = async (appVersion: string): Promise<void> => {
      vi.stubEnv('ORCA_QA_WSL_AUTO_MOVE_STAGE2', 'on')
      await configureWslHostsGateFromDisk(h.userDataPath, appVersion, PACKAGED)
    }

    it('turns Stage 2 on for a prerelease with no published policy', async () => {
      await launchWith(PRERELEASE)
      await h.orchestrator().trigger('Ubuntu', 'connect')
      expect(h.ports.start).toHaveBeenCalledTimes(1)
    })

    it('is never read on a stable build', async () => {
      await launchWith(APP_VERSION)
      await wakeAll()
      h.expectNoMove()
    })

    it('never overrides a cached block or a closed launch gate', async () => {
      writeFileSync(
        join(h.userDataPath, wslHostsPolicyCacheFileName('next')),
        JSON.stringify({ version: 1, revision: 1, wslHosts: 'block' })
      )
      await launchWith(PRERELEASE)
      await wakeAll()
      rmSync(join(h.userDataPath, wslHostsPolicyCacheFileName('next')))
      vi.stubEnv('ORCA_INTERNAL_WSL_HOSTS', '0')
      await launchWith(PRERELEASE)
      await wakeAll()
      h.expectNoMove()
    })

    it('still yields to a downloaded kill switch', async () => {
      await launchWith(PRERELEASE)
      await h.download({ policy: { autoMoveStage2Hardened: false }, revision: 1 })
      await wakeAll()
      h.expectNoMove()
    })
  })

  it('stops new moves when a download turns it off mid-run, and a later on does not restart them', async () => {
    await h.switchOn()
    await h.download({ policy: { autoMoveStage2Hardened: false }, revision: 2 })
    await h.orchestrator().trigger('Ubuntu', 'connect')
    await h.download({ policy: { autoMoveStage2Hardened: true }, revision: 3 })
    await h.orchestrator().trigger('Ubuntu', 'startup')
    expect(h.ports.prepareHost).not.toHaveBeenCalled()
    h.expectNoMove()
    // The user's own Move is never Stage 2: the kill switch leaves it alone.
    await h.orchestrator().userAction('Ubuntu', 'retry')
    await h.orchestrator().whenIdle()
    expect(h.ports.start).toHaveBeenCalledTimes(1)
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
