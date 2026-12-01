import { z } from 'zod'
import type { CreateHostedReviewResult } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  HostedReviewApiRequestError,
  requestHostedReviewJson
} from '../source-control/hosted-review-api-request'
import { cnbReviewCredentialSetupHint, getCnbReviewToken } from '../host/cnb-review-credential'

const scopesSchema = lazyZodSchema(() => z.object({ scopes: z.array(z.string()).nullish() }))

type CnbPullRequestBody = {
  head: string
  base: string
  title: string
  body?: string
}

export async function cnbRequest(
  path: string,
  token: string | null,
  body?: CnbPullRequestBody
): Promise<unknown> {
  const url = new URL(`https://api.cnb.cool/${path}`)
  try {
    return await requestHostedReviewJson(
      url,
      {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        credentials: 'omit',
        headers: {
          Accept: 'application/vnd.cnb.api+json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      },
      15_000
    )
  } catch (error) {
    const status = error instanceof HostedReviewApiRequestError ? error.status : null
    const unconfirmed =
      !!body &&
      (status === null ||
        status >= 500 ||
        (error instanceof HostedReviewApiRequestError && error.unconfirmed))
    throw new HostedReviewApiRequestError(status ? `CNB HTTP ${status}` : 'CNB request failed', {
      status,
      unconfirmed
    })
  }
}

export async function getCnbReviewScopes(): Promise<string[]> {
  const token = await getCnbReviewToken()
  return token
    ? (scopesSchema.parse(await cnbRequest('user/token/introspect', token)).scopes ?? [])
    : []
}

export function cnbCreateFailure(error: unknown): CreateHostedReviewResult {
  const status = error instanceof HostedReviewApiRequestError ? error.status : null
  if (status === 401 || status === 403) {
    return {
      ok: false,
      code: 'auth_required',
      reason: 'auth_required',
      error: cnbReviewCredentialSetupHint()
    }
  }
  if (status === 409) {
    return {
      ok: false,
      code: 'already_exists',
      reason: 'existing_review',
      error: 'A CNB pull request already exists for this branch.'
    }
  }
  if (status === 400 || status === 422) {
    return {
      ok: false,
      code: 'validation',
      reason: 'rejected',
      error: 'CNB rejected the pull request. Check the title and branches.'
    }
  }
  if (status === null || (error instanceof HostedReviewApiRequestError && error.unconfirmed)) {
    return {
      ok: false,
      code: 'unknown_completion',
      reason: 'creation_unconfirmed',
      error: 'PR creation may have completed. Refresh the branch review before retrying.'
    }
  }
  return {
    ok: false,
    code: 'unknown',
    reason: 'create_failed',
    error: `CNB could not create the pull request (HTTP ${status}).`
  }
}
