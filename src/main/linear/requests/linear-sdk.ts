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
  ...options
}: LinearClientCreateOptions): LinearClient {
  const sdk = loadLinearSdk()
  const client = new sdk.LinearClient(options)
  const requestOptions = client.options
  const requestHeaders = new Headers(requestOptions.headers)
  const authorization = requestHeaders.get('authorization') ?? ''
  const headerVariant = requestHeaders.get('public-file-urls-expire-in')
  let scope = linearRequestScope(requestOptions.apiUrl, authorization)
  const ownsDocument = !Object.hasOwn(options, 'body') && !Object.hasOwn(options, 'method')
  const supportsCache =
    ownsDocument &&
    (!options.headers ||
      [...new Headers(options.headers).keys()].every(
        (name) => name === 'public-file-urls-expire-in'
      ))

  const invoke = async <T>(
    run: () => Promise<T>,
    signal: AbortSignal | null | undefined
  ): Promise<T> => {
    signal?.throwIfAborted()
    const requestScope = scope
    checkLinearRateLimit(requestScope)
    try {
      return await run()
    } catch (error) {
      throw recordLinearRateLimit(requestScope, sdk.parseLinearError(error)) ?? error
    }
  }

  // A token that expired (say, while the Mac slept) is refreshed and the call tried once more.
  const withLogin = <T>(
    run: () => Promise<T>,
    transport = client.client,
    signal = requestOptions.signal
  ) =>
    reauthorize
      ? async (): Promise<T> => {
          try {
            return await invoke(run, signal)
          } catch (error) {
            signal?.throwIfAborted()
            const authorization = isAuthFailure(error) ? await reauthorize() : null
            if (authorization === null) {
              throw error
            }
            client.client.setHeader('Authorization', authorization)
            if (transport !== client.client) {
              transport.setHeader('Authorization', authorization)
            }
            scope = linearRequestScope(requestOptions.apiUrl, authorization)
            return await invoke(run, signal)
          }
        }
      : () => invoke(run, signal)
  const request = client.client.request.bind(client.client)
  const rawRequest = client.client.rawRequest.bind(client.client)

  const cacheRead = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ) => {
    const operation = typeof query === 'string' ? /^\s*query\s+(\w+)/.exec(query)?.[1] : undefined
    const ttl = operation && supportsCache && !headers ? linearReadTtl(operation) : undefined
    if (!operation || !ttl) {
      return undefined
    }
    options.signal?.throwIfAborted()
    checkLinearRateLimit(scope)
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
          withLogin(
            () => transport.rawRequest<Data, Variables>(query, variables),
            transport,
            signal
          ),
          transportOptions
        )
      }
    )
  }

  client.client.request = async <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ): Promise<Data> => {
    const cached = cacheRead<Data, Variables>(query, variables, headers)
    if (cached) {
      // The SDK only accepts successful envelopes with data.
      return (await cached).data!
    }
    return runUncached(query, () => request<Data, Variables>(query, variables, headers))
  }

  async function runUncached<T>(query: string, send: () => Promise<T>): Promise<T> {
    requestOptions.signal?.throwIfAborted()
    checkLinearRateLimit(scope)
    if (
      !ownsDocument ||
      typeof query !== 'string' ||
      !/^\s*mutation\s+(?!(?:create|update|delete)Comment\b)/.test(query)
    ) {
      return recoverLinearQuery(query, withLogin(send), requestOptions)
    }
    const originalScope = scope
    try {
      return await recoverLinearQuery(query, withLogin(send), requestOptions)
    } finally {
      // A cancelled or unconfirmed mutation may still have changed the issue.
      expireLinearIssues(scope)
      if (originalScope !== scope) {
        expireLinearIssues(originalScope)
      }
    }
  }

  client.client.rawRequest = async <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ) =>
    cacheRead<Data, Variables>(query, variables, headers) ??
    runUncached(query, () => rawRequest<Data, Variables>(query, variables, headers))
  return client
}
