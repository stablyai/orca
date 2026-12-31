import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { InfisicalConnectionResult } from '#shared/project/secrets/project-secret-types'
import {
  groupInfisicalQueries,
  infisicalTimeRemaining,
  isInfisicalMachineAccessToken,
  INVALID_INFISICAL_RESPONSE,
  isUnavailableInfisicalValue,
  trustedInfisicalDomain,
  UNAVAILABLE_INFISICAL_SECRET,
  type InfisicalQuery
} from './infisical-secret-provider'

const IdentityDetails = lazyZodSchema(() =>
  z.object({ identityDetails: z.object({ organization: z.object({ id: z.string().min(1) }) }) })
)
const SecretReply = lazyZodSchema(() =>
  z.object({
    secret: z.object({
      secretKey: z.string(),
      secretValue: z.string(),
      secretValueHidden: z.boolean().optional(),
      workspace: z.string().optional(),
      environment: z.string().optional(),
      secretPath: z.string().optional(),
      type: z.string().optional()
    })
  })
)

async function request(url: URL, token: string, signal: AbortSignal) {
  signal.throwIfAborted()
  return fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error',
    signal
  })
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) {
    return
  }
  const decoder = new TextDecoder()
  let bytes = 0
  let content = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return JSON.parse(content + decoder.decode())
      }
      bytes += value.byteLength
      if (bytes > 1_048_576) {
        return
      }
      content += decoder.decode(value, { stream: true })
    }
  } catch {
    return undefined
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** Verify the calling machine identity using the same endpoint as the CLI, with redirects disabled. */
export async function verifyInfisicalMachine(
  domain: string,
  token: string,
  signal: AbortSignal
): Promise<InfisicalConnectionResult> {
  try {
    const response = await request(new URL('/api/v1/identities/details', domain), token, signal)
    if (!response.ok) {
      await response.body?.cancel()
      return {
        status: [400, 401, 403].includes(response.status) ? 'token-rejected' : 'network'
      }
    }
    const body = await readJson(response)
    signal.throwIfAborted()
    return { status: IdentityDetails.safeParse(body).success ? 'verified' : 'token-rejected' }
  } catch {
    return { status: 'network' }
  }
}

export async function resolvePinnedInfisicalMachine(
  queries: readonly InfisicalQuery[],
  endpoint: string | undefined,
  token: string | undefined,
  deadline?: number
) {
  const errors = new Map<string, string>()
  const resolved = new Map<string, string>()
  const groups = groupInfisicalQueries(queries, errors)
  const domain = endpoint && trustedInfisicalDomain(endpoint)
  const remaining = infisicalTimeRemaining(deadline)
  const signal = remaining ? AbortSignal.timeout(remaining) : AbortSignal.abort()
  const batches = [...groups.values()].flatMap((group) => {
    const keys = new Map<string, InfisicalQuery[]>()
    for (const query of group) {
      const aliases = keys.get(query.secretKey)
      if (aliases) {
        aliases.push(query)
      } else {
        keys.set(query.secretKey, [query])
      }
    }
    return [...keys.values()]
  })
  const authError =
    !domain ||
    !token ||
    !/^[!-~]{1,8192}$/.test(token) ||
    token.startsWith('st.') ||
    !isInfisicalMachineAccessToken(token)
  let next = 0
  async function worker() {
    for (;;) {
      const aliases = batches[next++]
      const query = aliases?.[0]
      if (!query) {
        return
      }
      const result =
        authError || !domain || !token
          ? { error: 'Infisical authentication failed or expired' }
          : signal.aborted
            ? { error: 'Infisical CLI query timed out' }
            : await readMachineSecret(query, domain, token, signal)
      for (const { name } of aliases) {
        if (result.value === undefined) {
          errors.set(name, result.error ?? INVALID_INFISICAL_RESPONSE)
        } else {
          resolved.set(name, result.value)
        }
      }
    }
  }
  await Promise.all([worker(), worker()])
  return { errors, resolved }
}

async function readMachineSecret(
  query: InfisicalQuery,
  domain: string,
  token: string,
  signal: AbortSignal
) {
  const url = new URL(`/api/v4/secrets/${encodeURIComponent(query.secretKey)}`, domain)
  url.search = new URLSearchParams({
    projectId: query.infisicalProjectId,
    environment: query.environment,
    secretPath: query.path,
    includeImports: 'false',
    expandSecretReferences: 'false',
    type: 'shared'
  }).toString()
  try {
    const response = await request(url, token, signal)
    if (!response.ok) {
      if (response.status === 403) {
        const detail = await readJson(response)
        const messages =
          detail && typeof detail === 'object'
            ? ['error', 'message'].map((key) => Reflect.get(detail, key))
            : []
        return {
          error: messages.some(
            (message) =>
              typeof message === 'string' &&
              /TokenError|signature could not be verified|invalid signature|(?:jwt|token)(?: has)? expired/i.test(
                message
              )
          )
            ? 'Infisical authentication failed or expired'
            : 'Infisical access denied'
        }
      }
      await response.body?.cancel()
      if (response.status === 401) {
        return { error: 'Infisical authentication failed or expired' }
      }
      return {
        error: response.status === 404 ? UNAVAILABLE_INFISICAL_SECRET : 'Infisical CLI query failed'
      }
    }
    const payload = await readJson(response)
    if (signal.aborted) {
      return { error: 'Infisical CLI query timed out' }
    }
    const parsed = SecretReply.safeParse(payload)
    if (!parsed.success || parsed.data.secret.secretKey !== query.secretKey) {
      return { error: INVALID_INFISICAL_RESPONSE }
    }
    const { secretValue, secretValueHidden, workspace, environment, secretPath, type } =
      parsed.data.secret
    if (
      (workspace !== undefined && workspace !== query.infisicalProjectId) ||
      (environment !== undefined && environment !== query.environment) ||
      (secretPath !== undefined && secretPath !== query.path) ||
      (type !== undefined && type !== 'shared')
    ) {
      return { error: INVALID_INFISICAL_RESPONSE }
    }
    return secretValueHidden || isUnavailableInfisicalValue(secretValue)
      ? { error: UNAVAILABLE_INFISICAL_SECRET }
      : { value: secretValue }
  } catch {
    return {
      error: signal.aborted ? 'Infisical CLI query timed out' : 'Infisical CLI query failed'
    }
  }
}
