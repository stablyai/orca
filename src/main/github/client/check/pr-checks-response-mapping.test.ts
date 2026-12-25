import { expect, it } from 'vitest'
import {
  getProviderChecksOutcome,
  summarizeProviderChecks
} from '../../../../shared/source-control/checks/provider-check-summary'
import {
  derivePRCheckStatus,
  summarizePRCheckRollup
} from '../../../../shared/source-control/checks/pr-check-status'
import type { PRCheckContext } from './pr-check-rollup'
import { mapGraphQLPRCheckPages, mapRestCheckRun } from './pr-checks-response-mapping'

it.each([
  ['FAILURE', 'failure'],
  ['PENDING', 'pending']
] as const)(
  'preserves the rollup outcome for a %s status beside a same-name cancelled check',
  (state, outcome) => {
    const contexts: PRCheckContext[] = [
      {
        __typename: 'CheckRun',
        name: 'build',
        status: 'COMPLETED',
        conclusion: 'CANCELLED',
        checkSuite: { databaseId: 1 }
      },
      {
        __typename: 'StatusContext',
        context: 'build',
        state,
        targetUrl: 'https://ci.example/build'
      }
    ]
    const checks = mapGraphQLPRCheckPages(
      { owner: 'acme', repo: 'widgets' },
      { headSha: 'abc123', contexts, suites: [] }
    )

    expect(getProviderChecksOutcome(summarizePRCheckRollup(contexts))).toBe(outcome)
    expect(getProviderChecksOutcome(summarizeProviderChecks(checks))).toBe(outcome)
  }
)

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

it('keeps waiting check runs unfinished in REST and GraphQL responses', () => {
  const rest = mapRestCheckRun({ name: 'deploy', status: 'waiting', conclusion: null })
  const [graphql] = mapGraphQLPRCheckPages(
    { owner: 'acme', repo: 'widgets' },
    {
      headSha: 'abc123',
      contexts: [
        {
          __typename: 'CheckRun',
          name: 'deploy',
          status: 'WAITING',
          conclusion: null,
          checkSuite: { databaseId: 1 }
        }
      ],
      suites: []
    }
  )
  for (const check of [rest, graphql]) {
    expect(check).toMatchObject({ status: 'queued', conclusion: 'pending' })
  }
})
