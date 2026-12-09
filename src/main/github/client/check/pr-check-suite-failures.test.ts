import { expect, it } from 'vitest'
import { summarizePRCheckRollup } from '../../../../shared/source-control/checks/pr-check-status'
import { prCheckRollupRows, type PRCheckPages } from './pr-check-rollup'
import { mapGraphQLPRCheckPages } from './pr-checks-response-mapping'
import { restPRCheckRollupRows } from './rest-pr-check-pages'

const ownerRepo = { owner: 'stablyai', repo: 'orca' }
const headSha = '33a63f68db54eaebc815b398ec9842de6cb6b403'

// GitHub's actual 2026-12-09 response for this head has six failed suites and zero check runs.
const capturedSuites = [
  { id: 129902579191, conclusion: 'failure' },
  { id: 129902579235, conclusion: 'failure' },
  { id: 129902579347, conclusion: 'failure' },
  { id: 129902579533, conclusion: 'failure' },
  { id: 129902579722, conclusion: 'failure' },
  { id: 129911175262, conclusion: 'startup_failure' }
].map((suite) => ({
  ...suite,
  status: 'completed',
  latest_check_runs_count: 0,
  app: { name: 'GitHub Actions' }
}))

it('keeps actual jobless failures in both provider rollups and the detailed check list', () => {
  const pages: PRCheckPages = {
    headSha,
    contexts: [],
    suites: capturedSuites.map((suite) => ({
      databaseId: suite.id,
      conclusion: suite.conclusion === 'startup_failure' ? 'STARTUP_FAILURE' : 'FAILURE',
      checkRuns: { totalCount: suite.latest_check_runs_count },
      app: suite.app
    }))
  }

  expect(summarizePRCheckRollup(prCheckRollupRows(pages))).toMatchObject({
    state: 'failure',
    total: 6,
    failed: 6,
    pending: 0
  })
  expect(summarizePRCheckRollup(restPRCheckRollupRows([], [], capturedSuites))).toMatchObject({
    state: 'failure',
    total: 6,
    failed: 6,
    pending: 0
  })
  const checks = mapGraphQLPRCheckPages(ownerRepo, pages)
  expect(checks).toHaveLength(6)
  expect(checks.every((check) => check.conclusion === 'failure')).toBe(true)
  expect(checks[5]).toMatchObject({
    name: 'GitHub Actions #129911175262',
    url: `https://github.com/stablyai/orca/commits/${headSha}/checks#check-suite-129911175262`
  })
})

it('does not revive superseded jobs or double-count a represented suite, and keeps approval pending', () => {
  const pages: PRCheckPages = {
    headSha,
    contexts: [
      {
        __typename: 'CheckRun',
        name: 'build',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        checkSuite: { databaseId: 2 }
      }
    ],
    suites: [
      { databaseId: 1, conclusion: 'FAILURE', checkRuns: { totalCount: 1 } },
      { databaseId: 2, conclusion: 'FAILURE', checkRuns: { totalCount: 0 } },
      { databaseId: 3, conclusion: 'ACTION_REQUIRED', checkRuns: { totalCount: 0 } }
    ]
  }
  const expected = { state: 'pending', total: 2, passed: 1, failed: 0, pending: 1 }
  expect(summarizePRCheckRollup(prCheckRollupRows(pages))).toMatchObject(expected)
  expect(mapGraphQLPRCheckPages(ownerRepo, pages).map((check) => check.conclusion)).toEqual([
    'success',
    'action_required'
  ])
  expect(
    summarizePRCheckRollup(
      restPRCheckRollupRows(
        [{ name: 'build', status: 'completed', conclusion: 'success', check_suite: { id: 2 } }],
        [],
        pages.suites.map((suite) => ({
          id: suite.databaseId,
          status: 'completed',
          conclusion: suite.conclusion?.toLowerCase() ?? null,
          latest_check_runs_count: suite.checkRuns?.totalCount
        }))
      )
    )
  ).toMatchObject(expected)
})
