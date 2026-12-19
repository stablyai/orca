import { describe, expect, it } from 'vitest'
import { markUpNextSeen, unseenSuggestions } from './bot-look-around-seen'
import {
  beginRun,
  EMPTY_BOT_LOOK,
  endRun,
  lookHistory,
  OPEN_FOR_MS,
  resolve,
  STARTED_RECALL_MS,
  SUGGEST_REFUSALS,
  suggest,
  type BotLookState
} from './bot-look-around-state'
import { BotLookAroundStore } from './bot-look-around-store'

const BASE_TIME = Date.UTC(2026, 11, 1, 9, 0)

function runWithSuggestion(
  state: BotLookState,
  sessionId: string,
  input: { title: string; why: string; ask: string; link?: string },
  at: number
) {
  const started = beginRun(state, sessionId, at)
  const suggested = suggest(started, sessionId, input, at + 1)
  return {
    state: endRun(suggested.state, sessionId, at + 2),
    outcome: suggested.outcome
  }
}

describe('look-around suggestion deduplication', () => {
  it('refuses a started suggestion within 14 days across link/title variations and allows it after', () => {
    const link = 'https://github.com/acme-test/widget/pull/88'
    const first = runWithSuggestion(
      EMPTY_BOT_LOOK,
      'run-1',
      {
        title: 'Review PR 88 cache invalidation',
        why: 'Waiting on your review.',
        ask: 'Review PR 88 for cache invalidation issues.',
        link
      },
      BASE_TIME
    )
    expect(first.outcome.ok).toBe(true)
    if (!first.outcome.ok) {
      throw new Error('expected first suggestion to succeed')
    }

    const startedAt = BASE_TIME + 1_000
    const started = resolve(first.state, first.outcome.suggestion.id, 'started', startedAt)
    expect(started.outcome.ok).toBe(true)

    const withinBoundary = startedAt + STARTED_RECALL_MS
    const run2 = beginRun(started.state, 'run-2', withinBoundary)

    // Same normalized link with a different title is refused.
    const sameLink = suggest(
      run2,
      'run-2',
      {
        title: 'Check widget PR 88',
        why: 'Still open.',
        ask: 'Check PR 88.',
        link: `${link}/files#diff-1`
      },
      withinBoundary
    )
    expect(sameLink.outcome).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.started })

    // Dropped link with whitespace/case change on the same title is refused.
    const droppedLink = suggest(
      run2,
      'run-2',
      {
        title: '  REVIEW   pr 88 cache invalidation ',
        why: 'Still open.',
        ask: 'Review PR 88.'
      },
      withinBoundary
    )
    expect(droppedLink.outcome).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.started })

    // Linkless started suggestion is also refused when retried with a link added.
    const linklessFirst = runWithSuggestion(
      EMPTY_BOT_LOOK,
      'run-a',
      {
        title: 'Rotate staging webhook secret',
        why: 'Expires tomorrow.',
        ask: 'Rotate the staging webhook secret.'
      },
      BASE_TIME
    )
    if (!linklessFirst.outcome.ok) {
      throw new Error('expected linkless suggestion to succeed')
    }
    const linklessStarted = resolve(
      linklessFirst.state,
      linklessFirst.outcome.suggestion.id,
      'started',
      startedAt
    ).state
    const runB = beginRun(linklessStarted, 'run-b', withinBoundary)
    const addedLink = suggest(
      runB,
      'run-b',
      {
        title: 'rotate  STAGING webhook secret',
        why: 'Still pending.',
        ask: 'Rotate the staging webhook secret.',
        link: 'https://linear.app/acme/issue/ENG-404'
      },
      withinBoundary
    )
    expect(addedLink.outcome).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.started })

    // After 14 days, the started suggestion is allowed again.
    const afterWindow = startedAt + STARTED_RECALL_MS + 1
    const run3 = beginRun(started.state, 'run-3', afterWindow)
    const allowed = suggest(
      run3,
      'run-3',
      {
        title: 'Review PR 88 cache invalidation',
        why: 'Back waiting on your review.',
        ask: 'Review PR 88 again.',
        link
      },
      afterWindow
    )
    expect(allowed.outcome.ok).toBe(true)
  })

  it('refuses a dismissed suggestion with or without its link and across case or spacing changes', () => {
    const link = 'https://github.com/acme-test/widget/issues/19'
    const run1 = beginRun(EMPTY_BOT_LOOK, 'run-1', BASE_TIME)
    const linked = suggest(
      run1,
      'run-1',
      {
        title: 'Triage issue 19 flaky build',
        why: 'Assigned to you.',
        ask: 'Triage issue 19.',
        link
      },
      BASE_TIME + 1
    )
    const linkless = suggest(
      linked.state,
      'run-1',
      {
        title: 'Reply to Sam about Q4 deploy freeze',
        why: 'Asked yesterday.',
        ask: 'Draft a reply to Sam.'
      },
      BASE_TIME + 2
    )
    expect(linked.outcome.ok && linkless.outcome.ok).toBe(true)
    if (!linked.outcome.ok || !linkless.outcome.ok) {
      throw new Error('expected initial suggestions to succeed')
    }

    let state = endRun(linkless.state, 'run-1', BASE_TIME + 3)
    state = resolve(state, linked.outcome.suggestion.id, 'dismissed', BASE_TIME + 100).state
    state = resolve(state, linkless.outcome.suggestion.id, 'dismissed', BASE_TIME + 101).state

    const run2At = BASE_TIME + 10_000
    const run2 = beginRun(state, 'run-2', run2At)

    // Linked dismissal refused with normalized link and different title.
    expect(
      suggest(
        run2,
        'run-2',
        {
          title: 'Completely different title',
          why: 'Still open.',
          ask: 'Check issue 19.',
          link: `${link}#issuecomment-5`
        },
        run2At
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.dismissed })

    // Linked dismissal refused when link is dropped and title varies by case/whitespace.
    expect(
      suggest(
        run2,
        'run-2',
        {
          title: '  TRIAGE   issue 19 flaky build ',
          why: 'Still open.',
          ask: 'Triage issue 19.'
        },
        run2At
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.dismissed })

    // Linkless dismissal refused when a link is added with case/whitespace change.
    expect(
      suggest(
        run2,
        'run-2',
        {
          title: 'reply to  SAM about q4 deploy freeze',
          why: 'Still waiting.',
          ask: 'Reply to Sam.',
          link: 'https://acme.slack.com/archives/C123/p1700000000'
        },
        run2At
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.dismissed })

    // Linkless dismissal refused without a link.
    expect(
      suggest(
        run2,
        'run-2',
        {
          title: 'Reply to Sam about Q4 deploy freeze',
          why: 'Still waiting.',
          ask: 'Reply to Sam.'
        },
        run2At
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.dismissed })
  })

  it('keeps id and createdAt when an open suggestion repeats with the same title and link, without marking it new', () => {
    const link = 'https://linear.app/acme/issue/OPS-52'
    const first = runWithSuggestion(
      EMPTY_BOT_LOOK,
      'run-1',
      {
        title: 'Approve OPS-52 database migration window',
        why: 'Needs sign-off before Friday.',
        ask: 'Approve OPS-52.',
        link
      },
      BASE_TIME
    )
    expect(first.outcome.ok).toBe(true)
    if (!first.outcome.ok) {
      throw new Error('expected first suggestion to succeed')
    }
    const originalId = first.outcome.suggestion.id
    const originalCreatedAt = first.outcome.suggestion.createdAt

    const seenAt = BASE_TIME + 5_000
    const seenState = markUpNextSeen(first.state, seenAt)
    expect(unseenSuggestions(seenState, seenAt)).toBe(0)

    const repeatAt = BASE_TIME + 4 * 60 * 60 * 1000
    const repeated = runWithSuggestion(
      seenState,
      'run-2',
      {
        title: 'Approve OPS-52 database migration window',
        why: 'Still needs sign-off before Friday.',
        ask: 'Approve OPS-52.',
        link
      },
      repeatAt
    )
    expect(repeated.outcome.ok).toBe(true)
    if (!repeated.outcome.ok) {
      throw new Error('expected repeat suggestion to succeed')
    }
    expect(repeated.outcome.suggestion.id).toBe(originalId)
    expect(repeated.outcome.suggestion.createdAt).toBe(originalCreatedAt)
    expect(unseenSuggestions(repeated.state, repeatAt + 10)).toBe(0)
  })

  it('includes links in lookHistory for open, started, and dismissed suggestions', () => {
    const openLink = 'https://github.com/acme-test/widget/pull/101'
    const startedLink = 'https://linear.app/acme/issue/ENG-202'
    const dismissedLink = 'https://github.com/acme-test/widget/issues/303'

    let state = beginRun(EMPTY_BOT_LOOK, 'run-1', BASE_TIME)
    const openSug = suggest(
      state,
      'run-1',
      { title: 'Review PR 101', why: 'Ready.', ask: 'Review PR 101.', link: openLink },
      BASE_TIME + 1
    )
    const startedSug = suggest(
      openSug.state,
      'run-1',
      { title: 'Investigate ENG-202', why: 'Blocking.', ask: 'Check ENG-202.', link: startedLink },
      BASE_TIME + 2
    )
    const dismissedSug = suggest(
      startedSug.state,
      'run-1',
      { title: 'Close issue 303', why: 'Stale.', ask: 'Close 303.', link: dismissedLink },
      BASE_TIME + 3
    )
    const plainSug = suggest(
      dismissedSug.state,
      'run-1',
      { title: 'Send weekly status note', why: 'Due today.', ask: 'Draft status note.' },
      BASE_TIME + 4
    )
    if (!openSug.outcome.ok || !startedSug.outcome.ok || !dismissedSug.outcome.ok) {
      throw new Error('expected suggestions to succeed')
    }

    state = endRun(plainSug.state, 'run-1', BASE_TIME + 5)
    state = resolve(state, startedSug.outcome.suggestion.id, 'started', BASE_TIME + 10).state
    state = resolve(state, dismissedSug.outcome.suggestion.id, 'dismissed', BASE_TIME + 11).state

    expect(lookHistory(state, BASE_TIME + 20)).toEqual({
      open: [{ title: 'Review PR 101', link: openLink }, { title: 'Send weekly status note' }],
      started: [{ title: 'Investigate ENG-202', link: startedLink }],
      dismissed: [{ title: 'Close issue 303', link: dismissedLink }]
    })
  })

  it('loads legacy bot-look-around.json without dismissal keys/links or started resolvedAt and enforces refusals', () => {
    const legacyJson = JSON.stringify({
      bots: {
        'bot-minimal': {
          runs: [{ sessionId: 'old-run', startedAt: BASE_TIME, endedAt: BASE_TIME + 50 }],
          suggestions: []
        },
        'bot-legacy': {
          runs: [{ sessionId: 'old-run-1', startedAt: BASE_TIME, endedAt: BASE_TIME + 50 }],
          suggestions: [
            {
              id: 'sug-started',
              title: 'Follow up on PR 77 timeout',
              why: 'CI timed out.',
              ask: 'Check PR 77.',
              link: 'https://github.com/acme-test/widget/pull/77',
              createdAt: BASE_TIME,
              runSessionId: 'old-run-1',
              status: 'started'
            },
            {
              id: 'sug-dismissed',
              title: 'Archive old release branch',
              why: 'Branch is merged.',
              ask: 'Delete branch.',
              link: 'https://github.com/acme-test/widget/pull/55',
              createdAt: BASE_TIME,
              runSessionId: 'old-run-1',
              status: 'dismissed',
              resolvedAt: BASE_TIME + 10
            }
          ],
          dismissals: [
            { title: 'Clean up test fixtures', at: BASE_TIME + 5 },
            {
              title: 'Archive old release branch',
              key: 'link:github.com/acme-test/widget/pull/55',
              at: BASE_TIME + 10
            }
          ]
        }
      }
    })

    const store = new BotLookAroundStore(
      {
        read: () => legacyJson,
        write: async () => {}
      },
      () => {}
    )

    // Bot saved before dismissals existed loads with empty dismissals.
    expect(store.get('bot-minimal').dismissals).toEqual([])

    const loaded = store.get('bot-legacy')
    const checkAt = BASE_TIME + 1_000
    expect(lookHistory(loaded, checkAt)).toEqual({
      open: [],
      started: [
        {
          title: 'Follow up on PR 77 timeout',
          link: 'https://github.com/acme-test/widget/pull/77'
        }
      ],
      dismissed: [
        { title: 'Clean up test fixtures' },
        {
          title: 'Archive old release branch',
          link: 'https://github.com/acme-test/widget/pull/55'
        }
      ]
    })

    const run = beginRun(loaded, 'new-run', checkAt)
    expect(
      suggest(
        run,
        'new-run',
        {
          title: 'Follow up on PR 77 timeout',
          why: 'Still failing.',
          ask: 'Check PR 77.'
        },
        checkAt
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.started })

    expect(
      suggest(
        run,
        'new-run',
        {
          title: 'clean up  TEST fixtures',
          why: 'Still messy.',
          ask: 'Clean fixtures.',
          link: 'https://github.com/acme-test/widget/pull/90'
        },
        checkAt
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.dismissed })

    expect(
      suggest(
        run,
        'new-run',
        {
          title: 'Archive old release branch',
          why: 'Still around.',
          ask: 'Delete branch.'
        },
        checkAt
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.dismissed })
  })

  it('keeps in-window started suggestions when expired() trims past the 200-entry cap', () => {
    const link = 'https://github.com/acme-test/widget/pull/250'
    const startedAt = BASE_TIME + 1_000
    const checkAt = startedAt + 5 * 24 * 60 * 60 * 1000
    const filler = Array.from({ length: 210 }, (_, index) => ({
      id: `replaced-${index}`,
      title: `Old suggestion ${index}`,
      why: 'Earlier run.',
      ask: 'Do earlier task.',
      createdAt: BASE_TIME + 2_000 + index,
      runSessionId: `old-run-${index}`,
      status: 'replaced' as const,
      resolvedAt: BASE_TIME + 3_000 + index
    }))
    const state: BotLookState = {
      ...EMPTY_BOT_LOOK,
      runs: [{ sessionId: 'run-initial', startedAt: BASE_TIME, endedAt: BASE_TIME + 50 }],
      suggestions: [
        {
          id: 'started-keep',
          title: 'Review PR 250 billing retry',
          why: 'Waiting on review.',
          ask: 'Review PR 250.',
          link,
          createdAt: BASE_TIME,
          runSessionId: 'run-initial',
          status: 'started',
          resolvedAt: startedAt
        },
        ...filler
      ]
    }

    const trimmed = endRun(beginRun(state, 'run-trim', checkAt), 'run-trim', checkAt + 10)
    expect(trimmed.suggestions.length).toBe(200)
    expect(trimmed.suggestions.some((entry) => entry.id === 'started-keep')).toBe(true)
    expect(lookHistory(trimmed, checkAt + 20).started).toEqual([
      { title: 'Review PR 250 billing retry', link }
    ])

    const nextRun = beginRun(trimmed, 'run-after-trim', checkAt + 30)
    expect(
      suggest(
        nextRun,
        'run-after-trim',
        {
          title: 'Review PR 250 billing retry',
          why: 'Still open.',
          ask: 'Review PR 250.',
          link
        },
        checkAt + 31
      ).outcome
    ).toEqual({ ok: false, refusal: SUGGEST_REFUSALS.started })
  })

  it('recovers links for keyless legacy dismissals in lookHistory via normalized title', () => {
    const link = 'https://github.com/acme-test/widget/pull/317'
    const state: BotLookState = {
      ...EMPTY_BOT_LOOK,
      suggestions: [
        {
          id: 'dismissed-legacy',
          title: 'Close stale PR 317',
          why: 'No longer needed.',
          ask: 'Close PR 317.',
          link,
          createdAt: BASE_TIME,
          runSessionId: 'old-run',
          status: 'dismissed',
          resolvedAt: BASE_TIME + 10
        }
      ],
      dismissals: [{ title: '  CLOSE  stale PR 317 ', at: BASE_TIME + 10 }]
    }

    expect(lookHistory(state, BASE_TIME + 100).dismissed).toEqual([
      { title: '  CLOSE  stale PR 317 ', link }
    ])
  })
})

const state: BotLookState = {
  ...EMPTY_BOT_LOOK,
  suggestions: [
    { id: 's', title: 'T', why: 'w', ask: 'a', createdAt: 0, runSessionId: 'run', status: 'open' }
  ]
}

describe('resolve', () => {
  it('refuses an open suggestion past its age and expires it, recording no 30-day dismissal', () => {
    expect(resolve(state, 's', 'dismissed', OPEN_FOR_MS).outcome.ok).toBe(true)
    const late = resolve(state, 's', 'started', OPEN_FOR_MS + 1)
    expect(late.outcome).toEqual({ ok: false, refusal: 'no_longer_listed' })
    expect(late.state.dismissals).toEqual([])
    expect(late.state.suggestions[0].status).toBe('replaced')
  })
})
