import { afterEach, describe, expect, it } from 'vitest'
import {
  noteWslMoveAutoMoveAtLaunch,
  noteWslMoveAutoMoveLive,
  resetWslMoveAutoMoveForTests,
  wslMoveAutoMoveBucket
} from '../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { wslMoveAutoMoveState } from './wsl-move-auto-move-state'

/** The first install id whose rollout bucket satisfies `wanted`. */
function installWhere(wanted: (bucket: number) => boolean): string {
  for (let n = 0; ; n++) {
    const id = `install-${n}`
    if (wanted(wslMoveAutoMoveBucket(id) ?? -1)) {
      return id
    }
  }
}

afterEach(() => resetWslMoveAutoMoveForTests())

describe('wsl_move_auto_move', () => {
  it('reports a percent rollout as in or out for this install, and the ends as off and on', () => {
    const inside = installWhere((bucket) => bucket < 30)
    const outside = installWhere((bucket) => bucket >= 30)
    noteWslMoveAutoMoveAtLaunch(30)
    // Off until this run's download confirms the cached rollout.
    expect(wslMoveAutoMoveState(inside)).toBe('off')
    noteWslMoveAutoMoveLive(true)
    expect(wslMoveAutoMoveState(inside)).toBe('rollout_in')
    expect(wslMoveAutoMoveState(outside)).toBe('rollout_out')
    // An install without an id is only in a rollout that reaches everyone.
    expect(wslMoveAutoMoveState(undefined)).toBe('rollout_out')

    noteWslMoveAutoMoveAtLaunch(true)
    expect(wslMoveAutoMoveState(outside)).toBe('on')
    noteWslMoveAutoMoveAtLaunch(false)
    expect(wslMoveAutoMoveState(inside)).toBe('off')
  })

  it('follows a download that narrows the rollout mid-run', () => {
    noteWslMoveAutoMoveAtLaunch(true)
    noteWslMoveAutoMoveLive(0)
    expect(wslMoveAutoMoveState(installWhere(() => true))).toBe('off')
  })
})
