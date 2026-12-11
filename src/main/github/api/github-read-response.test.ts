import { expect, it } from 'vitest'
import {
  mapCheckConclusion,
  mapCheckRunRESTConclusion,
  mapCheckRunRESTStatus,
  mapCheckStatus
} from './github-read-response'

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

it('keeps waiting GitHub Actions check runs unfinished in REST and GraphQL responses', () => {
  const mapped = ['waiting', 'pending', 'requested', 'WAITING', 'PENDING', 'REQUESTED'].map(
    (status) => [mapCheckRunRESTStatus(status), mapCheckRunRESTConclusion(status, null)]
  )
  expect(mapped).toEqual([
    ['queued', 'pending'],
    ['queued', 'pending'],
    ['queued', 'pending'],
    ['queued', 'pending'],
    ['queued', 'pending'],
    ['queued', 'pending']
  ])
})
