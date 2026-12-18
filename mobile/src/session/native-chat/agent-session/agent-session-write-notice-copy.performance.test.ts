import { expect, it } from 'vitest'
import { mobileWriteNoticeSentences } from './agent-session-write-notice-copy'

// #56555: each returned card's caption formats a notice; the sentence table is built once per
// translator, not once per caption.
it('builds the write-notice sentences once per translator', () => {
  const t = (_key: string, fallback: string) => fallback
  const first = mobileWriteNoticeSentences(t)
  for (let index = 0; index < 1_000; index++) {
    expect(mobileWriteNoticeSentences(t)).toBe(first)
  }
  expect(first.pickDropsApprovals()).toContain("That agent can't ask before it acts")
})
