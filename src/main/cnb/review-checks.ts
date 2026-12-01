import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { PRCheckDetail } from '../../shared/github/checks/check-types'
import type { HostedReviewInfo } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'
import { cnbRequest } from './review-api'

const checksSchema = lazyZodSchema(() =>
  z.object({
    state: z.string().optional(),
    statuses: z
      .array(
        z.object({
          state: z.string().optional(),
          context: z.string().nullish(),
          target_url: z.string().nullish()
        })
      )
      .nullish()
  })
)

function checkState(state: string | undefined): HostedReviewInfo['status'] {
  switch (state?.toLowerCase() ?? '') {
    case 'success':
      return 'success'
    case 'error':
    case 'failure':
    case 'failed':
    case 'canceled':
    case 'cancelled':
      return 'failure'
    case 'pending':
    case 'running':
    case 'queued':
      return 'pending'
    default:
      return 'neutral'
  }
}

function cnbCheckUrl(value: string | null | undefined): string | null {
  const url = value ? URL.parse(value) : null
  return url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    ? url.href
    : null
}

export async function getCnbReviewChecks(pullPath: string, token: string | null) {
  const payload = await cnbRequest(`${pullPath}/commit-statuses`, token).catch((error: unknown) => {
    if (
      error instanceof HostedReviewApiRequestError &&
      [401, 403, 404].includes(error.status ?? 0)
    ) {
      return null
    }
    throw error
  })
  if (!payload) {
    return null
  }
  const checks = checksSchema.parse(payload)
  const counts = { total: 0, passed: 0, failed: 0, pending: 0, neutral: 0 }
  const rows = (checks.statuses ?? []).map((check): PRCheckDetail => {
    const status = checkState(check.state)
    counts.total += 1
    counts[status === 'success' ? 'passed' : status === 'failure' ? 'failed' : status] += 1
    return {
      name: check.context || 'CNB',
      status: status === 'pending' ? 'in_progress' : 'completed',
      conclusion: status,
      url: cnbCheckUrl(check.target_url)
    }
  })
  const state = checkState(checks.state)
  return {
    state,
    rows,
    summary: { ...counts, state: counts.total ? state : ('none' as const) }
  }
}
