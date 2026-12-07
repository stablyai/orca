import { afterEach, expect, it } from 'vitest'
import {
  inflightProjectViewRequests,
  projectViewFetchAttemptAt
} from '@/store/github/requests/request-coordination'
import { shouldRefetchProjectViewOnShow } from './project-view-focus-refetch'

afterEach(() => {
  projectViewFetchAttemptAt.clear()
  inflightProjectViewRequests.clear()
})

function shouldRefetchForRequest(input: {
  now: number
  requestKey: string
  cacheFetchedAt: number | null
}): boolean {
  return shouldRefetchProjectViewOnShow({
    now: input.now,
    cacheFetchedAt: input.cacheFetchedAt,
    attemptAt: projectViewFetchAttemptAt.get(input.requestKey) ?? null,
    inFlight: inflightProjectViewRequests.has(input.requestKey)
  })
}

it('refetches a shown project only after the interval since the newer read', () => {
  expect(
    shouldRefetchProjectViewOnShow({
      now: 100_000,
      cacheFetchedAt: 55_001,
      attemptAt: null,
      inFlight: false
    })
  ).toBe(false)
  expect(
    shouldRefetchProjectViewOnShow({
      now: 100_000,
      cacheFetchedAt: 55_000,
      attemptAt: null,
      inFlight: false
    })
  ).toBe(true)
  expect(
    shouldRefetchProjectViewOnShow({
      now: 100_000,
      cacheFetchedAt: 10_000,
      attemptAt: 80_000,
      inFlight: false
    })
  ).toBe(false)
  expect(
    shouldRefetchProjectViewOnShow({
      now: 125_000,
      cacheFetchedAt: 10_000,
      attemptAt: 80_000,
      inFlight: false
    })
  ).toBe(true)
})

it('does not start another project fetch while one is running', () => {
  expect(
    shouldRefetchProjectViewOnShow({
      now: 1_000_000,
      cacheFetchedAt: 0,
      attemptAt: 0,
      inFlight: true
    })
  ).toBe(false)
})

it('scopes in-flight and attempt times to one project request key', () => {
  projectViewFetchAttemptAt.set('board-a', 80_000)
  inflightProjectViewRequests.set('board-a', {
    promise: new Promise(() => {}),
    requestId: 1,
    force: true
  })

  expect(
    shouldRefetchForRequest({
      now: 100_000,
      requestKey: 'board-a',
      cacheFetchedAt: 10_000
    })
  ).toBe(false)
  expect(
    shouldRefetchForRequest({
      now: 100_000,
      requestKey: 'board-b',
      cacheFetchedAt: 10_000
    })
  ).toBe(true)
})

it('keeps a failed-attempt cooldown after a remount', () => {
  projectViewFetchAttemptAt.set('board-a', 80_000)

  expect(
    shouldRefetchForRequest({
      now: 100_000,
      requestKey: 'board-a',
      cacheFetchedAt: 10_000
    })
  ).toBe(false)
  expect(
    shouldRefetchForRequest({
      now: 125_000,
      requestKey: 'board-a',
      cacheFetchedAt: 10_000
    })
  ).toBe(true)
})
