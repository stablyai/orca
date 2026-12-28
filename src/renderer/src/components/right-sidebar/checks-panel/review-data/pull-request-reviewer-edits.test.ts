import { describe, expect, it } from 'vitest'
import type {
  HostedReviewPropertiesResult,
  HostedReviewReviewer
} from '#shared/rpc-contract/source-control/hosted-review-params'
import { propertyEditsFor, type PropertyChanges } from './pull-request-property-edits'
import { nextGitLabReviewerIds, reviewerRules } from './pull-request-reviewer-edits'

type Person = Extract<HostedReviewReviewer, { kind: 'user' }>

const person = (login: string, rest: Partial<Person> = {}): Person => ({
  kind: 'user',
  login,
  avatarUrl: '',
  requested: true,
  state: null,
  ...rest
})
const ann = person('ann', { id: 1 })
const bo = person('bo', { id: 2 })
const cy = person('cy', { id: 3 })

const read = (rest: Partial<HostedReviewPropertiesResult>): HostedReviewPropertiesResult => ({
  canClose: true,
  canReopen: true,
  canChangeDraft: true,
  canEditLabels: true,
  canRequestReviewers: true,
  allowsMultipleReviewers: true,
  ...rest
})

describe('nextGitLabReviewerIds', () => {
  it('keeps reviewers someone else added, and never writes from a partial list', () => {
    const changes = { add: [cy], remove: [ann] }
    expect(nextGitLabReviewerIds(read({ reviewers: [ann, bo] }), changes)).toEqual([2, 3])
    expect(() => nextGitLabReviewerIds(read({}), changes)).toThrow()
    expect(() =>
      nextGitLabReviewerIds(read({ reviewers: [ann, person('no-id')] }), changes)
    ).toThrow()
  })

  it('replaces the reviewer on a project that allows one', () => {
    const current = read({ reviewers: [bo], allowsMultipleReviewers: false })
    expect(nextGitLabReviewerIds(current, { add: [cy], remove: [ann] })).toEqual([3])
  })
})

describe('reviewer edits', () => {
  function editsFor(reviewKey: string, reviewers: HostedReviewReviewer[]) {
    const writes: PropertyChanges<HostedReviewReviewer>[] = []
    const edits = propertyEditsFor(reviewKey, reviewers, reviewerRules, {
      save: async (changes) => void writes.push(changes),
      onSaved: () => {},
      onFailed: () => {},
      errorText: () => 'Refused'
    })
    return { edits, writes }
  }

  it('swaps a single reviewer in one save', () => {
    const { edits, writes } = editsFor('gitlab', [ann])
    edits.toggle(bo, true)
    expect(writes).toEqual([{ add: [bo], remove: [ann] }])
    expect(edits.getSnapshot().items).toEqual([bo])
  })

  it('withdraws a request without hiding the review, and keeps a team apart from a person', () => {
    const team = {
      kind: 'team',
      slug: 'ann',
      combinedSlug: 'acme/ann',
      requested: true,
      state: null
    } as const
    const reviewed = person('ann', { state: 'APPROVED' })
    const { edits } = editsFor('github', [reviewed, team])
    edits.toggle(reviewed)
    expect(edits.getSnapshot().items).toEqual([{ ...reviewed, requested: false }, team])
  })
})
