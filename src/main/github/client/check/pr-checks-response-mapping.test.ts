import { expect, it } from 'vitest'
import {
  derivePRCheckStatus,
  summarizePRCheckRollup
} from '../../../../shared/source-control/checks/pr-check-status'
import type { PRCheckContext } from './pr-check-rollup'
import { mapGraphQLPRCheckPages } from './pr-checks-response-mapping'

it('lists a required status that has not reported yet as pending, matching the rollup summary', () => {
  const contexts: PRCheckContext[] = [
    {
      __typename: 'CheckRun',
      name: 'build',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      checkSuite: { databaseId: 1 }
    },
    { __typename: 'StatusContext', context: 'required-review', state: 'EXPECTED' }
  ]
  const checks = mapGraphQLPRCheckPages(
    { owner: 'acme', repo: 'widgets' },
    { headSha: 'abc123', contexts, suites: [] }
  )
  expect(checks.find((check) => check.name === 'required-review')).toMatchObject({
    status: 'queued',
    conclusion: 'pending'
  })
  expect(derivePRCheckStatus(checks)).toBe('pending')
  expect(summarizePRCheckRollup(contexts).state).toBe('pending')
})
