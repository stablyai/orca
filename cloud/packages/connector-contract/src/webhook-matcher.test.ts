import { describe, expect, it } from 'vitest'
import {
  WEBHOOK_BODY_LIMITS,
  matchesWebhookCall,
  webhookBodyFits,
  webhookCallSubject,
  webhookFiltersProblem,
  webhookPicks,
  type WebhookCallView,
  type WebhookFilters,
  type WebhookWhere
} from './webhook-matcher.js'

// Shaped like a Sentry issue alert.
const sentry: WebhookCallView = {
  headers: { 'sentry-hook-resource': 'event_alert', 'content-type': 'application/json' },
  body: {
    action: 'triggered',
    data: {
      event: {
        issue_id: 4512,
        level: 'error',
        environment: 'production',
        title: 'TypeError: x is undefined',
        tags: ['web', 'checkout'],
        release: null,
        count: '12'
      }
    }
  }
}

const matches = (where: WebhookWhere[], call = sentry) => matchesWebhookCall({ where }, call)

describe('matchesWebhookCall', () => {
  it('ANDs body clauses with case-insensitive header names', () => {
    expect(matches([{ path: 'body.data.event.level', op: '=', values: ['error'] }])).toBe(true)
    expect(
      matches([
        { path: 'body.data.event.level', op: 'in', values: ['warning', 'error'] },
        { path: 'body.data.event.environment', op: '!=', values: ['staging'] },
        { path: 'headers.Sentry-Hook-Resource', op: '=', values: ['event_alert'] }
      ])
    ).toBe(true)
    expect(
      matches([
        { path: 'body.data.event.level', op: '=', values: ['error'] },
        { path: 'body.data.event.environment', op: '=', values: ['staging'] }
      ])
    ).toBe(false)
  })

  it('compares strings exactly and numbers as numbers', () => {
    expect(matches([{ path: 'body.data.event.level', op: '=', values: ['Error'] }])).toBe(false)
    expect(matches([{ path: 'body.data.event.issue_id', op: '=', values: ['4512.0'] }])).toBe(true)
    expect(matches([{ path: 'body.data.event.count', op: '=', values: ['12'] }])).toBe(true)
    expect(matches([{ path: 'body.data.event.count', op: '=', values: ['12.0'] }])).toBe(false)
    expect(matches([{ path: 'body.data.event.title', op: '=', values: ['0'] }])).toBe(false)
  })

  it('never equates two different ids through a lossy number', () => {
    const call: WebhookCallView = {
      headers: {},
      body: JSON.parse(
        '{"code":"0042","n":42,"big":"9007199254740993","bigN":9007199254740993,"huge":"1e309","hugeN":1e309}'
      )
    }
    const equal = (path: string, value: string) =>
      matches([{ path: `body.${path}`, op: '=', values: [value] }], call)
    expect(equal('code', '42')).toBe(false)
    expect(equal('n', '0042')).toBe(true)
    expect(equal('big', '9007199254740992')).toBe(false)
    expect(equal('bigN', '9007199254740993')).toBe(false)
    expect(equal('bigN', '9007199254740992')).toBe(false)
    expect(equal('huge', '2e309')).toBe(false)
    expect(equal('hugeN', '1e309')).toBe(false)
    expect(matches([{ path: 'body.bigN', op: '!=', values: ['9007199254740993'] }], call)).toBe(
      true
    )
    expect(webhookCallSubject({ subjectFrom: 'body.bigN' }, call)).toBeUndefined()
  })

  it('matches an array when any item does, and != only when none does', () => {
    expect(matches([{ path: 'body.data.event.tags', op: '=', values: ['checkout'] }])).toBe(true)
    expect(matches([{ path: 'body.data.event.tags', op: '!=', values: ['checkout'] }])).toBe(false)
    expect(matches([{ path: 'body.data.event.tags[1]', op: '=', values: ['checkout'] }])).toBe(true)
    expect(matches([{ path: 'body.data.event.tags[2]', op: 'exists' }])).toBe(false)
  })

  it('reads missing and null as absent: only !=, !in, !contains and !exists match them', () => {
    for (const path of [
      'body.data.event.release',
      'body.data.missing',
      'body.data.event.level.x'
    ]) {
      expect(matches([{ path, op: '!exists' }])).toBe(true)
      expect(matches([{ path, op: '!=', values: ['x'] }])).toBe(true)
      expect(matches([{ path, op: '!in', values: ['x', 'y'] }])).toBe(true)
      expect(matches([{ path, op: '!contains', values: ['n'] }])).toBe(true)
      expect(matches([{ path, op: 'exists' }])).toBe(false)
      expect(matches([{ path, op: '=', values: ['null'] }])).toBe(false)
      expect(matches([{ path, op: 'in', values: ['null', 'x'] }])).toBe(false)
      expect(matches([{ path, op: 'contains', values: ['n'] }])).toBe(false)
    }
  })

  it('reads only own properties', () => {
    expect(matches([{ path: 'body.data.toString', op: 'exists' }])).toBe(false)
    expect(matches([{ path: 'body.data.event.tags.length', op: 'exists' }])).toBe(false)
  })

  it('finds a substring in any case with contains', () => {
    expect(
      matches([{ path: 'body.data.event.title', op: 'contains', values: ['typeerror'] }])
    ).toBe(true)
    expect(matches([{ path: 'body.data.event.tags', op: 'contains', values: ['CHECK'] }])).toBe(
      true
    )
    expect(matches([{ path: 'body.data.event', op: 'contains', values: ['error'] }])).toBe(false)
  })

  it('takes contains= over the body text, and a text body only as a whole', () => {
    const text = { headers: {}, body: 'Disk FULL on db-1' }
    expect(matchesWebhookCall({ textContains: 'disk full' }, text)).toBe(true)
    expect(matches([{ path: 'body', op: 'contains', values: ['db-1'] }], text)).toBe(true)
    expect(matches([{ path: 'body.0', op: 'exists' }], text)).toBe(false)
    expect(matchesWebhookCall({ textContains: 'TYPEERROR' }, sentry)).toBe(true)
    expect(matchesWebhookCall({ textContains: 'rollback' }, sentry)).toBe(false)
  })

  it.each([
    ['a quote', 'said "ship it"'],
    ['a backslash', 'C:\\temp\\out'],
    ['a line break', 'ship it\nthen'],
    ['a tab', 'a\tb']
  ])('finds a phrase with %s in one string of a JSON body', (_name, phrase) => {
    const call = { headers: {}, body: { comment: { body: `He ${phrase} and left`, n: 1 } } }
    expect(matchesWebhookCall({ textContains: phrase.toUpperCase() }, call)).toBe(true)
    expect(matchesWebhookCall({ textContains: `${phrase}!` }, call)).toBe(false)
  })

  it('keeps contains= on the JSON text, but never joins two strings', () => {
    const call = { headers: {}, body: { action: 'opened', list: ['x', 'say "hi"'], b: 'there' } }
    expect(matchesWebhookCall({ textContains: '"action":"opened"' }, call)).toBe(true)
    expect(matchesWebhookCall({ textContains: 'hi" there' }, call)).toBe(false)
    const literal = { headers: {}, body: { text: 'a\\nthen' } }
    expect(matchesWebhookCall({ textContains: '\nthen' }, literal)).toBe(false)
  })

  it('never reads a forbidden or unrooted path', () => {
    const polluted = { headers: {}, body: JSON.parse('{"__proto__": {"x": "1"}, "y": "1"}') }
    expect(matches([{ path: 'body.__proto__.x', op: 'exists' }], polluted)).toBe(false)
    expect(matches([{ path: 'y', op: 'exists' }], polluted)).toBe(false)
  })

  it('matches scalar and array paths with !in and !contains', () => {
    expect(matches([{ path: 'body.data.event.level', op: '!in', values: ['info', 'warning'] }])).toBe(
      true
    )
    expect(matches([{ path: 'body.data.event.level', op: '!in', values: ['warning', 'error'] }])).toBe(
      false
    )
    expect(matches([{ path: 'body.data.event.tags', op: '!in', values: ['mobile', 'api'] }])).toBe(
      true
    )
    expect(
      matches([{ path: 'body.data.event.tags', op: '!in', values: ['mobile', 'checkout'] }])
    ).toBe(false)
    expect(
      matches([{ path: 'body.data.event.title', op: '!contains', values: ['syntaxerror'] }])
    ).toBe(true)
    expect(
      matches([{ path: 'body.data.event.title', op: '!contains', values: ['TYPEERROR'] }])
    ).toBe(false)
    expect(matches([{ path: 'body.data.event.tags', op: '!contains', values: ['check'] }])).toBe(
      false
    )
    expect(matches([{ path: 'body.data.event.tags', op: '!contains', values: ['mobile'] }])).toBe(
      true
    )
  })

  it('matches [] wildcard paths across object arrays, scalar arrays, nested arrays, empty arrays and nulls', () => {
    const call: WebhookCallView = {
      headers: {},
      body: {
        labels: [null, { name: 'no-title' }, { title: 'a11y' }, { title: 'type::bug' }],
        onlyA11y: [{ title: 'a11y' }],
        empty: [],
        missingField: [{ name: 'only-name' }, { title: null }],
        tags: ['web', 'checkout'],
        groups: [{ tags: ['alpha', 'beta'] }, { tags: [] }, { tags: ['gamma'] }],
        matrix: [
          [1, 2],
          [3, 4]
        ]
      }
    }

    // Object array with a match
    expect(matches([{ path: 'body.labels[].title', op: '=', values: ['type::bug'] }], call)).toBe(
      true
    )
    expect(matches([{ path: 'body.labels[].title', op: '!=', values: ['type::bug'] }], call)).toBe(
      false
    )
    expect(
      matches([{ path: 'body.labels[].title', op: 'in', values: ['type::bug', 'type::incident'] }], call)
    ).toBe(true)
    expect(
      matches(
        [{ path: 'body.labels[].title', op: '!in', values: ['type::bug', 'type::incident'] }],
        call
      )
    ).toBe(false)
    expect(matches([{ path: 'body.labels[].title', op: 'contains', values: ['BUG'] }], call)).toBe(
      true
    )
    expect(matches([{ path: 'body.labels[].title', op: '!contains', values: ['bug'] }], call)).toBe(
      false
    )
    expect(matches([{ path: 'body.labels[].title', op: 'exists' }], call)).toBe(true)
    expect(matches([{ path: 'body.labels[].title', op: '!exists' }], call)).toBe(false)

    // Non-empty object array without a match
    expect(
      matches(
        [{ path: 'body.onlyA11y[].title', op: '!in', values: ['type::bug', 'type::incident'] }],
        call
      )
    ).toBe(true)
    expect(
      matches([{ path: 'body.onlyA11y[].title', op: '!=', values: ['type::bug'] }], call)
    ).toBe(true)
    expect(
      matches([{ path: 'body.onlyA11y[].title', op: '!contains', values: ['bug'] }], call)
    ).toBe(true)

    // Empty array, missing array, and elements lacking the trailing property
    for (const path of ['body.empty[].title', 'body.nope[].title', 'body.missingField[].title']) {
      expect(matches([{ path, op: '=', values: ['x'] }], call)).toBe(false)
      expect(matches([{ path, op: '!=', values: ['x'] }], call)).toBe(true)
      expect(matches([{ path, op: 'in', values: ['x', 'y'] }], call)).toBe(false)
      expect(matches([{ path, op: '!in', values: ['x', 'y'] }], call)).toBe(true)
      expect(matches([{ path, op: 'contains', values: ['x'] }], call)).toBe(false)
      expect(matches([{ path, op: '!contains', values: ['x'] }], call)).toBe(true)
      expect(matches([{ path, op: 'exists' }], call)).toBe(false)
      expect(matches([{ path, op: '!exists' }], call)).toBe(true)
    }

    // Scalar arrays and nested arrays (flattening one leaf array layer)
    expect(matches([{ path: 'body.tags[]', op: '=', values: ['checkout'] }], call)).toBe(true)
    expect(matches([{ path: 'body.tags[]', op: '!in', values: ['api', 'db'] }], call)).toBe(true)
    expect(matches([{ path: 'body.groups[].tags', op: '=', values: ['gamma'] }], call)).toBe(true)
    expect(matches([{ path: 'body.groups[].tags', op: '!contains', values: ['delta'] }], call)).toBe(
      true
    )
    expect(matches([{ path: 'body.matrix[][]', op: '=', values: ['3.0'] }], call)).toBe(true)
    expect(matches([{ path: 'body.matrix[][]', op: '!in', values: ['5', '6'] }], call)).toBe(true)
  })

  it('routes GitLab Issue Hook approvals exclusively between implementation and bug bots', () => {
    const shared: WebhookWhere[] = [
      { path: 'headers.x-gitlab-event', op: '=', values: ['Issue Hook'] },
      { path: 'body.changes.labels.current[].title', op: '=', values: ['agent::approved'] },
      { path: 'body.changes.labels.previous[].title', op: '!=', values: ['agent::approved'] }
    ]
    const botA: WebhookFilters = {
      where: [
        ...shared,
        { path: 'body.labels[].title', op: '!in', values: ['type::bug', 'type::incident'] }
      ]
    }
    const botB: WebhookFilters = {
      where: [
        ...shared,
        { path: 'body.labels[].title', op: 'in', values: ['type::bug', 'type::incident'] }
      ]
    }
    const hook = (labels: string[], previous: string[], current: string[]): WebhookCallView => ({
      headers: { 'x-gitlab-event': 'Issue Hook' },
      body: {
        labels: labels.map((title) => ({ title })),
        changes: {
          labels: {
            previous: previous.map((title) => ({ title })),
            current: current.map((title) => ({ title }))
          }
        }
      }
    })

    // Newly approved feature issue with a label sorting before agent::approved, empty previous
    const featureApproved = hook(['a11y', 'agent::approved'], [], ['a11y', 'agent::approved'])
    expect(matchesWebhookCall(botA, featureApproved)).toBe(true)
    expect(matchesWebhookCall(botB, featureApproved)).toBe(false)

    // Newly approved bug issue (type::bug at index > 0)
    const bugApproved = hook(
      ['a11y', 'agent::approved', 'type::bug'],
      ['a11y', 'type::bug'],
      ['a11y', 'agent::approved', 'type::bug']
    )
    expect(matchesWebhookCall(botA, bugApproved)).toBe(false)
    expect(matchesWebhookCall(botB, bugApproved)).toBe(true)

    // Already approved issue re-saved (neither bot starts)
    const alreadyApproved = hook(
      ['a11y', 'agent::approved', 'type::incident'],
      ['a11y', 'agent::approved', 'type::incident'],
      ['a11y', 'agent::approved', 'type::incident']
    )
    expect(matchesWebhookCall(botA, alreadyApproved)).toBe(false)
    expect(matchesWebhookCall(botB, alreadyApproved)).toBe(false)

    // Other label edit without approval (neither bot starts)
    const unapproved = hook(['type::bug'], [], ['type::bug'])
    expect(matchesWebhookCall(botA, unapproved)).toBe(false)
    expect(matchesWebhookCall(botB, unapproved)).toBe(false)
  })
})

describe('webhookBodyFits', () => {
  const nested = (depth: number) => JSON.parse(`${'['.repeat(depth)}${']'.repeat(depth)}`)

  it('holds a body to its depth and node budget without recursing', () => {
    expect(webhookBodyFits(nested(WEBHOOK_BODY_LIMITS.maxDepth))).toBe(true)
    expect(webhookBodyFits(nested(WEBHOOK_BODY_LIMITS.maxDepth + 1))).toBe(false)
    expect(webhookBodyFits(nested(100_000))).toBe(false)
    expect(webhookBodyFits(new Array(WEBHOOK_BODY_LIMITS.maxNodes - 1).fill(0))).toBe(true)
    expect(webhookBodyFits(new Array(WEBHOOK_BODY_LIMITS.maxNodes).fill(0))).toBe(false)
    expect(webhookBodyFits('text')).toBe(true)
  })

  it('matches a body past it without exhausting the stack, and contains= never', () => {
    // 20,001 bytes, far inside the body cap.
    const call = { headers: {}, body: nested(10_000) }
    expect(matchesWebhookCall({}, call)).toBe(true)
    expect(matchesWebhookCall({ where: [{ path: 'body[0]', op: 'exists' }] }, call)).toBe(true)
    expect(matchesWebhookCall({ textContains: '[' }, call)).toBe(false)
    expect(webhookPicks({ pick: ['body[0][0]'] }, call)).toHaveLength(1)
  })

  it('never finds a phrase with a quote in a string past the node budget', () => {
    const body = (padding: number) => [...Array.from({ length: padding }, () => 0), 'a "q"']
    const fits = { headers: {}, body: body(WEBHOOK_BODY_LIMITS.maxNodes - 2) }
    const past = { headers: {}, body: body(WEBHOOK_BODY_LIMITS.maxNodes) }
    expect(matchesWebhookCall({ textContains: 'a "q"' }, fits)).toBe(true)
    expect(matchesWebhookCall({ textContains: 'a "q"' }, past)).toBe(false)
  })

  it('bounds wildcard expansion on large nested arrays without throwing or hanging', () => {
    const row = Array.from({ length: 500 }, () => ({ title: 'other' }))
    const matrix = Array.from({ length: 500 }, () => row)
    // 500 x 500 = 250,000 leaf objects (> maxNodes), with target placed past the node budget.
    const lateRow = [...row.slice(0, -1), { title: 'late-needle' }]
    matrix[499] = lateRow
    const call: WebhookCallView = { headers: {}, body: { matrix } }
    expect(matches([{ path: 'body.matrix[][].title', op: '=', values: ['other'] }], call)).toBe(
      true
    )
    expect(
      matches([{ path: 'body.matrix[][].title', op: '=', values: ['late-needle'] }], call)
    ).toBe(false)
  })
})

describe('subject-from= and subject=', () => {
  it('takes each call its subject from the payload', () => {
    expect(webhookCallSubject({ subjectFrom: 'body.data.event.issue_id' }, sentry)).toBe('4512')
    expect(webhookCallSubject({ subjectFrom: 'body.data.event.title' }, sentry)).toBe(
      'TypeError: x is undefined'
    )
    expect(webhookCallSubject({}, sentry)).toBeUndefined()
  })

  it('folds nothing for a missing, null, object, empty or overlong value', () => {
    for (const subjectFrom of ['body.data.nope', 'body.data.event.release', 'body.data.event']) {
      expect(webhookCallSubject({ subjectFrom }, sentry)).toBeUndefined()
    }
    const odd = { headers: {}, body: { empty: '', long: 'x'.repeat(257) } }
    expect(webhookCallSubject({ subjectFrom: 'body.empty' }, odd)).toBeUndefined()
    expect(webhookCallSubject({ subjectFrom: 'body.long' }, odd)).toBeUndefined()
  })

  it('keeps subject= a fixed value the subject must equal, in any case', () => {
    const filters = { subjectFrom: 'body.data.event.title', subject: 'typeerror: X is undefined' }
    expect(matchesWebhookCall(filters, sentry)).toBe(true)
    expect(matchesWebhookCall({ ...filters, subject: '4512' }, sentry)).toBe(false)
  })
})

describe('webhookPicks', () => {
  it('returns the picked fields the call has, in order', () => {
    expect(
      webhookPicks(
        { pick: ['body.data.event.title', 'body.nope', 'body.data.event.tags', 'headers.x'] },
        sentry
      )
    ).toEqual([
      { path: 'body.data.event.title', value: 'TypeError: x is undefined' },
      { path: 'body.data.event.tags', value: ['web', 'checkout'] }
    ])
  })
})

describe('webhookFiltersProblem', () => {
  it('accepts filters within the caps, including [] wildcards and negated operators in where=', () => {
    expect(
      webhookFiltersProblem({
        where: [
          { path: 'body.items[0].id', op: 'in', values: ['1', '2'] },
          { path: 'body.labels[].title', op: '!in', values: ['type::bug', 'type::incident'] },
          { path: 'body.groups[].tags[]', op: '!contains', values: ['wip'] },
          { path: 'body.a[].b[].c[].d[]', op: 'exists' },
          { path: 'headers.x-github-event', op: 'exists' }
        ],
        pick: ['body.title', 'body.items[0].id'],
        subjectFrom: 'body.id',
        subject: '42',
        textContains: 'deploy'
      })
    ).toBeNull()
  })

  it.each<[WebhookFilters, string]>([
    [{ where: [{ path: 'body.a.__proto__', op: '=', values: ['x'] }] }, `"body.a.__proto__"`],
    [{ where: [{ path: 'body.constructor', op: 'exists' }] }, `"body.constructor"`],
    [
      { where: [{ path: 'body.a[].b[].c[].d[].e[]', op: 'exists' }] },
      `"body.a[].b[].c[].d[].e[]" isn't a path`
    ],
    [{ pick: ['data.title'] }, `"data.title" isn't a path`],
    [{ pick: ['body.labels[].title'] }, `"body.labels[].title" isn't a path for pick=`],
    [
      { subjectFrom: 'body.labels[].title' },
      `"body.labels[].title" isn't a path for pick= or subject-from=`
    ],
    [{ subjectFrom: 'body.a b' }, `"body.a b"`],
    [{ subjectFrom: 'body..a' }, `"body..a"`],
    [{ where: [{ path: 'body.a', op: '=', values: ['x', 'y'] }] }, 'takes one value'],
    [{ where: [{ path: 'body.a', op: '!contains', values: ['x', 'y'] }] }, 'takes one value'],
    [{ where: [{ path: 'body.a', op: 'in', values: [] }] }, 'takes 1 to 10 values'],
    [{ where: [{ path: 'body.a', op: '!in', values: [] }] }, 'takes 1 to 10 values'],
    [
      {
        where: [
          { path: 'body.a', op: '!in', values: Array.from({ length: 11 }, (_, i) => String(i)) }
        ]
      },
      'takes 1 to 10 values'
    ],
    [{ where: [{ path: 'body.a', op: 'exists', values: ['x'] }] }, 'takes no value'],
    [{ where: [{ path: 'body.a', op: '=', values: [''] }] }, '1 to 200 characters'],
    [{ subject: '42' }, 'subject= needs subject-from='],
    [
      { where: Array.from({ length: 9 }, () => ({ path: 'body.a', op: 'exists' })) },
      'at most 8 where= clauses'
    ]
  ])('refuses %j', (filters, message) => {
    expect(webhookFiltersProblem(filters)).toContain(message)
  })
})
