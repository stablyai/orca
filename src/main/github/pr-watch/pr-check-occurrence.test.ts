import { expect, it } from 'vitest'
import { evaluatePRCheckOccurrence } from './pr-check-occurrence'

const skipped = (databaseId: number) => ({
  __typename: 'CheckRun',
  name: 'Publish Python Package',
  databaseId,
  status: 'COMPLETED',
  conclusion: 'SKIPPED',
  checkSuite: { databaseId: 7 }
})
const build = { ...skipped(1), name: 'build', conclusion: 'SUCCESS' }

it('reports a head once when two runs in one suite share a name', () => {
  const first = evaluatePRCheckOccurrence([build, skipped(2), skipped(3)], true, new Map())
  expect(first.verdict).toBe('success')
  const prior = new Map(first.contexts.map((row) => [row.context, row]))
  // GitHub returns the same runs in any order on the next poll.
  const again = evaluatePRCheckOccurrence([skipped(3), build, skipped(2)], true, prior)
  expect(again.verdict).toBeNull()
})
