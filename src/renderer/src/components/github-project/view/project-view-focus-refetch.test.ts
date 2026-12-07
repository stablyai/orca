import { expect, it } from 'vitest'
import { shouldRefetchProjectViewOnShow } from './project-view-focus-refetch'

const minIntervalMs = 45_000

it('refetches a shown project only after the interval since the newer read', () => {
  expect(
    shouldRefetchProjectViewOnShow({
      now: 100_000,
      cacheFetchedAt: 55_001,
      attemptAt: null,
      inFlight: false,
      minIntervalMs
    })
  ).toBe(false)
  expect(
    shouldRefetchProjectViewOnShow({
      now: 100_000,
      cacheFetchedAt: 55_000,
      attemptAt: null,
      inFlight: false,
      minIntervalMs
    })
  ).toBe(true)
  expect(
    shouldRefetchProjectViewOnShow({
      now: 100_000,
      cacheFetchedAt: 10_000,
      attemptAt: 80_000,
      inFlight: false,
      minIntervalMs
    })
  ).toBe(false)
  expect(
    shouldRefetchProjectViewOnShow({
      now: 125_000,
      cacheFetchedAt: 10_000,
      attemptAt: 80_000,
      inFlight: false,
      minIntervalMs
    })
  ).toBe(true)
})

it('does not start another project fetch while one is running', () => {
  expect(
    shouldRefetchProjectViewOnShow({
      now: 1_000_000,
      cacheFetchedAt: 0,
      attemptAt: 0,
      inFlight: true,
      minIntervalMs
    })
  ).toBe(false)
})
