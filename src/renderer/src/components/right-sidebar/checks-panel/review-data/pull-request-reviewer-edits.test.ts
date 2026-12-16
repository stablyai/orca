import { expect, it } from 'vitest'
import type { HostedReviewReviewer } from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'
import { PullRequestReviewerEdits, type ReviewerChange } from './pull-request-reviewer-edits'

const user = (
  login: string,
  extra: Partial<Extract<HostedReviewReviewer, { kind: 'user' }>> = {}
) => ({ kind: 'user', login, avatarUrl: '', requested: true, state: null, ...extra }) as const
const team = (combinedSlug: string) =>
  ({
    kind: 'team',
    slug: combinedSlug.split('/')[1],
    combinedSlug,
    requested: true,
    state: null
  }) as const

function harness() {
  const writes: { change: ReviewerChange; resolve: () => void; reject: () => void }[] = []
  const failures: (() => void)[] = []
  let settled = 0
  let sending: string[] = []
  const edits = new PullRequestReviewerEdits({
    write: (change) =>
      new Promise<void>((resolve, reject) => writes.push({ change, resolve, reject })),
    onChange: (state) => {
      sending = state.sending
    },
    onSettled: () => {
      settled += 1
    },
    onFailed: (retry) => failures.push(retry)
  })
  const tick = () => new Promise((r) => setTimeout(r, 0))
  return { edits, writes, failures, tick, settled: () => settled, sending: () => sending }
}

it('sends one write at a time and shows each change at once', async () => {
  const h = harness()
  const confirmed: HostedReviewReviewer[] = [user('maya')]
  h.edits.toggle(user('li', { requested: false }), h.edits.view(confirmed))
  h.edits.toggle(user('maya'), h.edits.view(confirmed))
  expect(h.edits.view(confirmed).map((r) => r.kind === 'user' && r.login)).toEqual(['li'])
  expect(h.writes.map((w) => [w.change.key, w.change.on])).toEqual([['user:li', true]])
  expect(h.sending()).toEqual(['user:li', 'user:maya'])
  h.writes[0].resolve()
  await h.tick()
  expect(h.writes.map((w) => [w.change.key, w.change.on])).toEqual([
    ['user:li', true],
    ['user:maya', false]
  ])
  expect(h.sending()).toEqual(['user:maya'])
  h.writes[1].resolve()
  await h.tick()
  expect(h.settled()).toBe(1)
  expect(h.sending()).toEqual([])
})

it('never withdraws a submitted review and keeps its badge when only the request goes', () => {
  const h = harness()
  const confirmed: HostedReviewReviewer[] = [
    user('maya', { requested: false, state: 'APPROVED' }),
    user('li', { requested: true, state: 'CHANGES_REQUESTED' })
  ]
  h.edits.toggle(confirmed[0], h.edits.view(confirmed))
  expect(h.writes).toHaveLength(0)
  h.edits.toggle(confirmed[1], h.edits.view(confirmed))
  expect(h.edits.view(confirmed)).toEqual([confirmed[0], { ...confirmed[1], requested: false }])
})

it('keeps a team and a person with the same name apart', () => {
  const h = harness()
  const confirmed: HostedReviewReviewer[] = [user('web')]
  h.edits.toggle(team('acme/web'), h.edits.view(confirmed))
  expect(h.edits.view(confirmed).map((r) => r.kind)).toEqual(['user', 'team'])
  expect(h.writes[0].change.key).toBe('team:acme/web')
})

it('drops a refused change, offers Retry, and ignores replies after the owner leaves', async () => {
  const h = harness()
  h.edits.toggle(user('li', { requested: false }), [])
  h.writes[0].reject()
  await h.tick()
  expect(h.edits.view([])).toEqual([])
  expect(h.failures).toHaveLength(1)
  h.failures[0]()
  expect(h.writes).toHaveLength(2)
  h.edits.dispose()
  h.writes[1].reject()
  await h.tick()
  expect(h.failures).toHaveLength(1)
  expect(h.settled()).toBe(1)
})

it('keeps a written change shown until a fresh snapshot includes it', async () => {
  const h = harness()
  h.edits.toggle(user('li', { requested: false }), [])
  h.writes[0].resolve()
  await h.tick()
  expect(h.edits.view([]).map((r) => r.kind === 'user' && r.login)).toEqual(['li'])
  h.edits.rebase()
  expect(h.edits.view([user('li')])).toEqual([user('li')])
  expect(h.edits.changes()).toEqual([])
})

it('drops a Retry once the change is no longer allowed', async () => {
  const h = harness()
  let allowed = true
  h.edits.setHandlers({
    onSettled: () => {},
    onFailed: (retry) => h.failures.push(retry),
    canRetry: () => allowed
  })
  h.edits.toggle(user('li', { requested: false }), [])
  h.writes[0].reject()
  await h.tick()
  allowed = false
  h.failures[0]()
  expect(h.writes).toHaveLength(1)
})
