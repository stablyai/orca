import { describe, expect, it } from 'vitest'
import {
  EMPTY_BOT_LOOK,
  OPEN_FOR_MS,
  beginRun,
  endRun,
  lookHistory,
  resolve,
  SUGGEST_REFUSALS,
  suggest,
  type BotLookState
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

  it('lists an expired open suggestion as new when it is suggested again', () => {
    const input = {
      title: 'Check stalled release PR',
      why: 'CI has been red since Tuesday.',
      ask: 'Investigate the failing CI job on PR 88.',
      link: 'https://github.com/acme-test/widget/pull/88'
    }
    const first = suggest(beginRun(EMPTY_BOT_LOOK, 'run-1', BASE_TIME), 'run-1', input, BASE_TIME)
    const seen = markUpNextSeen(endRun(first.state, 'run-1', BASE_TIME + 1_000), BASE_TIME + 2_000)

    const again = BASE_TIME + OPEN_FOR_MS + 1_000
    const second = suggest(beginRun(seen, 'run-2', again), 'run-2', input, again)
    expect(
      second.state.suggestions.map(({ status, createdAt }) => ({ status, createdAt }))
    ).toEqual([
      { status: 'replaced', createdAt: BASE_TIME },
      { status: 'open', createdAt: again }
    ])
    expect(second.state.suggestions[1]?.id).not.toBe(second.state.suggestions[0]?.id)
    expect(unseenSuggestions(second.state, again)).toBe(1)

    for (const error of [undefined, 'timed out']) {
      const ended = endRun(second.state, 'run-2', again + 100, error)
      expect(upNextItems(ended, again + 100).map((item) => item.createdAt)).toEqual([again])
    }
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
