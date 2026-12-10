import { describe, expect, it } from 'vitest'
import {
  WSL_MOVE_AUTO_MOVE_QA_ENV,
  wslMoveAutoMoveQaOverride
} from './wsl-move-auto-move-qa-override'

const env = (value: string) => ({ [WSL_MOVE_AUTO_MOVE_QA_ENV]: value })

describe('the Stage 2 QA override', () => {
  it('reads on, off and a percent on a prerelease build', () => {
    expect(wslMoveAutoMoveQaOverride(env('on'), '1.4.305-rc.1')).toBe(true)
    expect(wslMoveAutoMoveQaOverride(env(' OFF '), '1.4.305-rc.1')).toBe(false)
    expect(wslMoveAutoMoveQaOverride(env('25'), '1.4.305-rc.1')).toBe(25)
  })

  it('is never read on a stable build, or one whose version has no channel', () => {
    expect(wslMoveAutoMoveQaOverride(env('on'), '1.4.305')).toBeNull()
    expect(wslMoveAutoMoveQaOverride(env('on'), 'not-a-version')).toBeNull()
  })

  it('ignores a value it cannot read, and an unset one', () => {
    for (const value of ['yes', '101', '-1', '1e2', '']) {
      expect(wslMoveAutoMoveQaOverride(env(value), '1.4.305-rc.1')).toBeNull()
    }
    expect(wslMoveAutoMoveQaOverride({}, '1.4.305-rc.1')).toBeNull()
  })
})
