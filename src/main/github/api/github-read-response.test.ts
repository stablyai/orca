import { expect, it } from 'vitest'
import { mapCheckConclusion, mapCheckStatus } from './github-read-response'

it('maps gh pr checks error rows to failed and unstarted rows to pending', () => {
  const mapped = ['ERROR', 'EXPECTED', 'WAITING', 'REQUESTED'].map((state) => [
    mapCheckStatus(state),
    mapCheckConclusion(state)
  ])
  expect(mapped).toEqual([
    ['completed', 'failure'],
    ['queued', 'pending'],
    ['queued', 'pending'],
    ['queued', 'pending']
  ])
})
