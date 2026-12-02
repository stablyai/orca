import type {
  LinearClient,
  LinearClientOptions,
  LinearError,
  LinearGraphQLClient
} from '@linear/sdk'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { recoverLinearQuery } from './linear-request-recovery'
import { cachedLinearRead, expireLinearIssues, linearReadTtl } from './linear-read-cache'
import { checkLinearRateLimit, recordLinearRateLimit } from './linear-rate-limit'

// Keep a structural loader type without import-type expressions or eager SDK initialization.
export type LinearSdkModule = {
  LinearClient: new (options: LinearClientOptions) => LinearClient
  LinearGraphQLClient: new (url: string, options: RequestInit) => LinearGraphQLClient
  AuthenticationLinearError: new (...args: never[]) => Error
  parseLinearError: (error: unknown) => LinearError
  LinearError: new (...args: never[]) => LinearError
}

// Lazy synchronous loading keeps SDK parsing off startup; a separate module lets tests mock createRequire access.
const requireFromMain = createRequire(__filename)
let cached: LinearSdkModule | null = null

export function loadLinearSdk(): LinearSdkModule {
  // SAFETY: the pinned SDK exports the constructors described by its own declarations.
  cached ??= requireFromMain('@linear/sdk') as LinearSdkModule
  return cached
}

// reauthorize: a login whose token Linear refused gets one new Authorization value, or null.
export type LinearClientCreateOptions = LinearClientOptions & {
  reauthorize?: () => Promise<string | null>
  freshIssue?: boolean
  rateLimitAccount?: string
}

function isAuthFailure(error: unknown): boolean {
  const sdk = loadLinearSdk()
  return sdk.parseLinearError(error) instanceof sdk.AuthenticationLinearError
}

function linearRequestScope(url: string, authorization: string): string {
  return createHash('sha256').update(url).update('\0').update(authorization).digest('hex')
}

export function createLinearClient({
  reauthorize,
  freshIssue,
  rateLimitAccount,
  ...options
}: LinearClientCreateOptions): LinearClient {
  const sdk = loadLinearSdk()
  const client = new sdk.LinearClient(options)
  const requestOptions = client.options
  const requestHeaders = new Headers(requestOptions.headers)
  const authorization = requestHeaders.get('authorization') ?? ''
  const headerVariant = requestHeaders.get('public-file-urls-expire-in')
  let scope = linearRequestScope(requestOptions.apiUrl, authorization)
  const accountScope = rateLimitAccount
    ? linearRequestScope(
        requestOptions.apiUrl,
        `${options.accessToken ? 'oauth' : 'api-key'}\0${rateLimitAccount}`
      )
    : undefined
  const ownsDocument = !Object.hasOwn(options, 'body') && !Object.hasOwn(options, 'method')
  const supportsCache =
    ownsDocument &&
    (!options.headers ||
      [...new Headers(options.headers).keys()].every(
        (name) => name === 'public-file-urls-expire-in'
      ))

  const invoke = async <T>(requestScope: string, run: () => Promise<T>): Promise<T> => {
    checkLinearRateLimit(requestScope, accountScope)
    try {
      return await run()
    } catch (error) {
      throw recordLinearRateLimit(requestScope, sdk.parseLinearError(error), accountScope) ?? error
    }
  }

  // Reauthorize each reader outside the shared request so only callers with the new token can join its flight.
  async function withLogin<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      requestOptions.signal?.throwIfAborted()
      const authorization = reauthorize && isAuthFailure(error) ? await reauthorize() : null
      if (authorization === null) {
        throw error
      }
      client.client.setHeader('Authorization', authorization)
      scope = linearRequestScope(requestOptions.apiUrl, authorization)
      return run()
    }
  }
  const request = client.client.request.bind(client.client)
  const rawRequest = client.client.rawRequest.bind(client.client)

  const cacheRead = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ) => {
    const operation = typeof query === 'string' ? /^\s*query\s+(\w+)/.exec(query)?.[1] : undefined
    const ttl = operation && supportsCache && !headers ? linearReadTtl(operation) : undefined
    if (!operation || !ttl || (freshIssue && operation === 'OrcaAgentLinearIssue')) {
      return undefined
    }
    options.signal?.throwIfAborted()
    const requestScope = scope
    checkLinearRateLimit(requestScope, accountScope)
    return cachedLinearRead<Data>(
      scope,
      operation,
      query,
      variables,
      headerVariant,
      ttl,
      options.signal,
      (signal) => {
        const transportOptions = {
          ...requestOptions,
          signal,
          headers: { ...requestOptions.headers }
        }
        const transport = new sdk.LinearGraphQLClient(requestOptions.apiUrl, transportOptions)
        return recoverLinearQuery(
          query,
          () => invoke(requestScope, () => transport.rawRequest<Data, Variables>(query, variables)),
          transportOptions
        )
      }
    )
  }

  client.client.request = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ): Promise<Data> =>
    withLogin(async () => {
      const cached = cacheRead<Data, Variables>(query, variables, headers)
      if (cached) {
        // The SDK only accepts successful envelopes with data.
        return (await cached).data!
      }
      return runUncached(query, () => request<Data, Variables>(query, variables, headers))
    })

  async function runUncached<T>(query: string, send: () => Promise<T>): Promise<T> {
    requestOptions.signal?.throwIfAborted()
    checkLinearRateLimit(scope, accountScope)
    const sendAttempt = () => invoke(scope, send)
    if (
      !ownsDocument ||
      typeof query !== 'string' ||
      !/^\s*mutation\s+(?!(?:create|update|delete)Comment\b)/.test(query)
    ) {
      return recoverLinearQuery(query, sendAttempt, requestOptions)
    }
    const originalScope = scope
    try {
      return await recoverLinearQuery(query, sendAttempt, requestOptions)
    } finally {
      // A cancelled or unconfirmed mutation may still have changed the issue.
      expireLinearIssues(scope)
      if (originalScope !== scope) {
        expireLinearIssues(originalScope)
      }
    }
  }

  client.client.rawRequest = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ) =>
    withLogin(
      async () =>
        cacheRead<Data, Variables>(query, variables, headers) ??
        runUncached(query, () => rawRequest<Data, Variables>(query, variables, headers))
    )
  return client
}
