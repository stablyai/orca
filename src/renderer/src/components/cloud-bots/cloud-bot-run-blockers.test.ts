import { describe, expect, it } from 'vitest'
import { blockerText, splitRunBlockers } from './cloud-bot-run-copy'
import { BLOCKED_RUN, BLOCKERS } from './cloud-bots-run-fixtures'
import { NEEDS_YOU } from './cloud-bots-api-fixtures'

const question = { ...NEEDS_YOU[0]!, runId: BLOCKED_RUN.runId }
const otherRun = { ...BLOCKERS.dispatch, runId: 'cbr_ffffffffffffffffffffffff' }

describe('a blocked run’s blockers', () => {
  it('go under "Blocked" and never also in the list below', () => {
    const { blockers, rest } = splitRunBlockers(BLOCKED_RUN, [
      BLOCKERS.dispatch,
      question,
      BLOCKERS.unknownCode,
      otherRun
    ])
    expect(blockers).toEqual([BLOCKERS.dispatch, BLOCKERS.unknownCode])
    expect(rest).toEqual([question])
    for (const item of blockers) {
      expect(rest).not.toContain(item)
    }
  })

  it('stay in the list when the run isn’t waiting on a blocker, or has ended', () => {
    for (const run of [
      { ...BLOCKED_RUN, waitReason: 'question' },
      { ...BLOCKED_RUN, phase: 'finished' }
    ] as const) {
      expect(splitRunBlockers(run, [BLOCKERS.dispatch])).toEqual({
        blockers: [],
        rest: [BLOCKERS.dispatch]
      })
    }
  })

  it('show the server text as is, whatever the code, and the title with no prompt', () => {
    expect(blockerText(BLOCKERS.unknownCode)).toContain('image_moved_later_code')
    expect(blockerText(BLOCKERS.noPrompt)).toBe(BLOCKERS.noPrompt.title)
  })

  it('leave a reader the server sent none with just "Blocked"', () => {
    expect(splitRunBlockers(BLOCKED_RUN, [])).toEqual({ blockers: [], rest: [] })
  })
})
