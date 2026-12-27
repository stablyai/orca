import { describe, expect, it } from 'vitest'
import type { BotItemLinkView } from '#shared/bots/items/bot-items'
import { journalLines } from './bot-memory-journal'

const CLOSED_AT = new Date(2026, 10, 21, 15, 0).getTime()

function dispatchLink(
  ref: string,
  pr: Extract<BotItemLinkView, { kind: 'dispatch' }>['pr']
): BotItemLinkView {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title: null,
    state: 'completed',
    host: 'build-box',
    startedAt: CLOSED_AT - 10_000,
    settledAt: CLOSED_AT - 1_000,
    report: null,
    pr
  }
}

describe('journalLines', () => {
  it('ignores hidden dispatch PR links on paired servers instead of writing the dispatch ID as a PR', () => {
    const lines = journalLines({
      number: 12,
      title: 'Deploy service',
      status: 'done',
      closedAt: CLOSED_AT,
      links: [dispatchLink('d-123', { shown: false, reason: 'server' })]
    })

    expect(lines).toEqual(['- 2026-11-21 | item #12 | done | Deploy service'])
  })

  it('includes shown dispatch PR links and explicit PR links', () => {
    const lines = journalLines({
      number: 13,
      title: 'Fix race',
      status: 'done',
      closedAt: CLOSED_AT,
      links: [
        dispatchLink('d-456', {
          shown: true,
          ref: 'org/repo#42',
          number: 42,
          url: 'https://github.com/org/repo/pull/42',
          state: 'open',
          checks: null,
          review: null,
          checkedAt: null
        }),
        {
          kind: 'pr',
          ref: 'pr:org/repo#43',
          pr: null
        }
      ]
    })

    expect(lines).toEqual([
      '- 2026-11-21 | item #13 | done | PR #42 | Fix race',
      '- 2026-11-21 | item #13 | done | PR #43 | Fix race'
    ])
  })
})
