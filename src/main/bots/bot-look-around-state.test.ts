import { describe, expect, it } from 'vitest'
import {
  EMPTY_BOT_LOOK,
  OPEN_FOR_MS,
  beginRun,
  endRun,
  lookHistory,
  SUGGEST_REFUSALS,
  suggest
} from './bot-look-around-state'
import { markUpNextSeen, unseenSuggestions } from './bot-look-around-seen'
import { upNextItems } from './bot-look-around-up-next'
import { BotLookAroundStore } from './bot-look-around-store'

const BASE_TIME = Date.UTC(2026, 11, 1, 9, 0)

describe('look-around suggestion deduplication', () => {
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

  it('gives a fresh id and timestamp when re-suggesting an open entry already past OPEN_FOR_MS so endRun keeps it listed', () => {
    const input = {
      title: 'Check stalled release PR',
      why: 'CI has been red since Tuesday.',
      ask: 'Investigate the failing CI job on PR 88.',
      link: 'https://github.com/acme-test/widget/pull/88'
    }
    const run1 = beginRun(EMPTY_BOT_LOOK, 'run-1', BASE_TIME)
    const first = suggest(run1, 'run-1', input, BASE_TIME)
    expect(first.outcome.ok).toBe(true)
    if (!first.outcome.ok) {
      throw new Error('expected first suggest to succeed')
    }
    const firstSuggestion = first.outcome.suggestion
    const afterRun1 = markUpNextSeen(
      endRun(first.state, 'run-1', BASE_TIME + 1_000),
      BASE_TIME + 2_000
    )

    const resuggestAt = BASE_TIME + OPEN_FOR_MS + 1_000
    expect(upNextItems(afterRun1, resuggestAt)).toEqual([])
    expect(lookHistory(afterRun1, resuggestAt).open).toEqual([])

    const run2 = beginRun(afterRun1, 'run-2', resuggestAt)
    const second = suggest(
      run2,
      'run-2',
      { ...input, why: 'Still failing after weekend.' },
      resuggestAt
    )
    expect(second.outcome.ok).toBe(true)
    if (!second.outcome.ok) {
      throw new Error('expected second suggest to succeed')
    }
    expect(second.outcome.suggestion.id).not.toBe(firstSuggestion.id)
    expect(second.outcome.suggestion.createdAt).toBe(resuggestAt)

    expect(upNextItems(second.state, resuggestAt)).toEqual([
      {
        id: second.outcome.suggestion.id,
        title: input.title,
        why: 'Still failing after weekend.',
        ask: input.ask,
        link: input.link,
        source: 'github',
        createdAt: resuggestAt
      }
    ])
    expect(unseenSuggestions(second.state, resuggestAt)).toBe(1)

    const ended = endRun(second.state, 'run-2', resuggestAt + 100)
    expect(upNextItems(ended, resuggestAt + 100)).toEqual([
      {
        id: second.outcome.suggestion.id,
        title: input.title,
        why: 'Still failing after weekend.',
        ask: input.ask,
        link: input.link,
        source: 'github',
        createdAt: resuggestAt
      }
    ])
    expect(ended.suggestions.find((entry) => entry.id === firstSuggestion.id)?.status).toBe(
      'replaced'
    )

    const failedEnd = endRun(second.state, 'run-2', resuggestAt + 100, 'timed out')
    expect(upNextItems(failedEnd, resuggestAt + 100).map((item) => item.id)).toEqual([
      second.outcome.suggestion.id
    ])
    expect(failedEnd.suggestions.find((entry) => entry.id === firstSuggestion.id)?.status).toBe(
      'replaced'
    )
  })

  it('preserves id and createdAt when re-suggesting an open entry still within OPEN_FOR_MS', () => {
    const input = {
      title: 'Check stalled release PR',
      why: 'CI has been red since Tuesday.',
      ask: 'Investigate the failing CI job on PR 88.',
      link: 'https://github.com/acme-test/widget/pull/88'
    }
    const run1 = beginRun(EMPTY_BOT_LOOK, 'run-1', BASE_TIME)
    const first = suggest(run1, 'run-1', input, BASE_TIME)
    expect(first.outcome.ok).toBe(true)
    if (!first.outcome.ok) {
      throw new Error('expected first suggest to succeed')
    }
    const firstSuggestion = first.outcome.suggestion
    const afterRun1 = markUpNextSeen(
      endRun(first.state, 'run-1', BASE_TIME + 1_000),
      BASE_TIME + 2_000
    )

    const withinAt = BASE_TIME + OPEN_FOR_MS
    const run2 = beginRun(afterRun1, 'run-2', withinAt)
    const second = suggest(run2, 'run-2', { ...input, why: 'Updated reason.' }, withinAt)
    expect(second.outcome.ok).toBe(true)
    if (!second.outcome.ok) {
      throw new Error('expected second suggest to succeed')
    }
    expect(second.outcome.suggestion.id).toBe(firstSuggestion.id)
    expect(second.outcome.suggestion.createdAt).toBe(BASE_TIME)
    expect(second.outcome.suggestion.why).toBe('Updated reason.')
    expect(unseenSuggestions(second.state, withinAt)).toBe(0)
  })
})
