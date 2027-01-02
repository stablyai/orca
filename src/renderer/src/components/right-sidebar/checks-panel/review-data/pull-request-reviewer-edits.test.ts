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
      onFailed: () => {}
    })
    return { edits, writes }
  }

  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('keeps a saved reviewer when the row returns before a newer read', async () => {
    const reviewKey = 'left-and-returned'
    const older = [ann]
    const first = editsFor(reviewKey, older)
    const leave = first.edits.subscribe(() => {})
    first.edits.toggle(bo)
    await settled()
    leave()

    // The read after the save failed or is still running, so the row gets the older list again.
    const { edits } = editsFor(reviewKey, older)
    edits.rebase(older)
    expect(edits.getSnapshot().items).toEqual([ann, bo])

    const leaveAgain = edits.subscribe(() => {})
    edits.rebase([ann, cy])
    expect(edits.getSnapshot().items).toEqual([ann, cy])
    leaveAgain()
    expect(editsFor(reviewKey, [ann, cy]).edits).not.toBe(edits)
  })

  it('swaps a single reviewer in one save', () => {
    const { edits, writes } = editsFor('gitlab', [ann])
    edits.toggle(bo, true)
    expect(writes).toEqual([{ add: [bo], remove: [ann] }])
    expect(edits.getSnapshot().items).toEqual([bo])
  })

  it('shows only the new single reviewer when the pick before it is refused', async () => {
    const writes: PropertyChanges<HostedReviewReviewer>[] = []
    const retries: ((() => void) | null)[] = []
    const edits = propertyEditsFor('gitlab-refused', [ann], reviewerRules, {
      save: async (changes) => {
        if (writes.push(changes) === 1) {
          throw new Error('Refused')
        }
      },
      onSaved: () => {},
      onFailed: (_failure, retry) => retries.push(retry)
    })
    edits.toggle(bo, true)
    edits.toggle(cy, true)
    await settled()
    expect(writes).toEqual([
      { add: [bo], remove: [ann] },
      // The refused save may have landed after all.
      { add: [cy], remove: [ann, bo] }
    ])
    expect(edits.getSnapshot()).toEqual({ items: [cy], saving: false })
    expect(retries).toEqual([null])
  })

  it('keeps a newer single reviewer when an older Retry is clicked', async () => {
    const writes: PropertyChanges<HostedReviewReviewer>[] = []
    const retries: ((() => void) | null)[] = []
    const edits = propertyEditsFor('gitlab-old-retry', [ann], reviewerRules, {
      save: async (changes) => {
        if (writes.push(changes) === 1) {
          throw new Error('Refused')
        }
      },
      onSaved: () => {},
      onFailed: (_failure, retry) => retries.push(retry)
    })
    edits.toggle(bo, true)
    await settled()
    edits.toggle(cy, true)
    await settled()
    expect(retries).toEqual([expect.any(Function)])
    retries[0]?.()
    await settled()
    expect(writes).toHaveLength(2)
    expect(edits.getSnapshot()).toEqual({ items: [cy], saving: false })
  })

  it('asks a past reviewer again, withdraws it, then asks again', async () => {
    const reviewed = person('ann', { requested: false, state: 'APPROVED' })
    const { edits, writes } = editsFor('github-again', [reviewed])
    // The list offers the person without their review.
    const listed = person('ann', { requested: false })
    for (const requested of [true, false, true]) {
      edits.toggle(listed)
      await settled()
      expect(edits.getSnapshot().items).toEqual([{ ...reviewed, requested }])
    }
    expect(writes).toEqual([
      { add: [listed], remove: [] },
      { add: [], remove: [listed] },
      { add: [listed], remove: [] }
    ])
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
