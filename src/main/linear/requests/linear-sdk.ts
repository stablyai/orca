import type { LinearClient, LinearClientOptions, LinearError } from '@linear/sdk'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { recoverLinearQuery } from './linear-request-recovery'
import { checkLinearRateLimit, recordLinearRateLimit } from './linear-rate-limit'

// Keep a structural loader type without import-type expressions or eager SDK initialization.
export type LinearSdkModule = {
  LinearClient: new (options: LinearClientOptions) => LinearClient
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
  rateLimitAccount,
  ...options
}: LinearClientCreateOptions): LinearClient {
  const sdk = loadLinearSdk()
  const client = new sdk.LinearClient(options)
  const requestOptions = client.options
  const requestHeaders = new Headers(requestOptions.headers)
  const authorization = requestHeaders.get('authorization') ?? ''
  let scope = linearRequestScope(requestOptions.apiUrl, authorization)
  const accountScope = rateLimitAccount
    ? linearRequestScope(
        requestOptions.apiUrl,
        `${options.accessToken ? 'oauth' : 'api-key'}\0${rateLimitAccount}`
      )
    : undefined
  const invoke = async <T>(requestScope: string, run: () => Promise<T>): Promise<T> => {
    checkLinearRateLimit(requestScope, accountScope)
    try {
      return await run()
    } catch (error) {
      throw recordLinearRateLimit(requestScope, sdk.parseLinearError(error), accountScope) ?? error
    }
  }

  // An expired login gets one refresh before surfacing the response.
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

  const send = <T>(query: string, request: () => Promise<T>): Promise<T> =>
    withLogin(() => {
      requestOptions.signal?.throwIfAborted()
      checkLinearRateLimit(scope, accountScope)
      return recoverLinearQuery(query, () => invoke(scope, request), requestOptions)
    })

  client.client.request = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ) => send(query, () => request<Data, Variables>(query, variables, headers))

  client.client.rawRequest = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ) => send(query, () => rawRequest<Data, Variables>(query, variables, headers))
  return client
}
