import { resolveArtifactCloudApiUrl } from '../../artifacts/artifact-cloud-config'
import {
  ORCA_HOSTED_CLOUD_CONFIGURED,
  ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
} from '../../../shared/orca-cloud-policy'
import { createSkillCloudDeadline } from './skill-cloud-deadline'
import { SKILL_CLOUD_UNCODED_ERROR, SkillCloudRequestError } from './skill-cloud-request-error'

export async function skillCloudRequest<T>(input: {
  apiUrl?: string
  authToken?: string
  path: string
  method?: 'DELETE' | 'GET' | 'PATCH' | 'POST' | 'PUT'
  body?: unknown
  signal?: AbortSignal
  idempotencyKey?: string
  fetcher?: typeof fetch
  timeoutMs?: number
}): Promise<T> {
  if (!ORCA_HOSTED_CLOUD_CONFIGURED) {
    throw new Error(ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE)
  }
  const apiUrl = resolveArtifactCloudApiUrl(input.apiUrl)
  const url = new URL(input.path, `${apiUrl}/`)
  if (url.origin !== apiUrl || !url.pathname.startsWith('/v1/')) {
    throw new Error('skill-cloud-request-path-invalid')
  }
  const deadline = createSkillCloudDeadline({
    signal: input.signal,
    timeoutMs: input.timeoutMs,
    timeoutMessage: 'skill-cloud-request-timeout'
  })
  try {
    const response = await (input.fetcher ?? fetch)(url, {
      method: input.method ?? 'GET',
      headers: {
        ...(input.authToken ? { authorization: `Bearer ${input.authToken}` } : {}),
        accept: 'application/json',
        ...(input.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(input.idempotencyKey ? { 'idempotency-key': input.idempotencyKey } : {})
      },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      signal: deadline.signal,
      redirect: 'error'
    })
    if (response.status === 204) {
      return undefined as T
    }
    const value: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const error = value as { code?: unknown; message?: unknown } | null
      throw new SkillCloudRequestError(
        response.status,
        typeof error?.code === 'string' ? error.code : SKILL_CLOUD_UNCODED_ERROR,
        typeof error?.message === 'string' ? error.message : 'The skill Cloud request failed.'
      )
    }
    return value as T
  } finally {
    deadline.cleanup()
  }
}
