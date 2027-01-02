// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { makeDetails, makePR } from '../pull-request-sidebar-details.test-harness'
import {
  derivePullRequestSidebarDetailsState,
  type SidebarDetailDerivationInput
} from './pull-request-sidebar-detail-state'

// An unreadable description must never be offered for editing as an empty body.
it('distinguishes an unreadable description from a successful empty body', () => {
  const details = makeDetails(makePR(42), '')
  const input: SidebarDetailDerivationInput = {
    isGitHub: true,
    details,
    detailsLoading: false,
    detailsError: null,
    checks: [],
    gitLabPipelineCheck: null,
    checksLoaded: true,
    checksLoading: false,
    coldChecks: false,
    checksError: null,
    commentsCount: 0,
    commentsLoaded: true,
    commentsLoading: false,
    coldComments: false,
    commentsError: null
  }
  const unavailable = derivePullRequestSidebarDetailsState({
    ...input,
    details: { ...details, bodyUnavailable: true }
  })
  expect(unavailable.description.status).toBe('error')
  expect(derivePullRequestSidebarDetailsState(input).description).toMatchObject({
    status: 'loaded',
    empty: true
  })
})
