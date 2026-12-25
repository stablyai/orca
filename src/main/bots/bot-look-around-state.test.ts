import { describe, expect, it } from 'vitest'
import { beginRun, lookHistory, SUGGEST_REFUSALS, suggest } from './bot-look-around-state'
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
})
