import {
  AuthenticationLinearError,
  LinearClient,
  LinearError,
  parseLinearError,
  type LinearClientOptions,
  type LinearTeamHandle
} from './linear-graphql-client'
import { recoverLinearQuery } from './linear-request-recovery'

export { LinearClient, type LinearTeamHandle }

type LinearSdkModule = {
  LinearClient: typeof LinearClient
  AuthenticationLinearError: typeof AuthenticationLinearError
  parseLinearError: typeof parseLinearError
  LinearError: typeof LinearError
}

const LINEAR_SDK_MODULE: LinearSdkModule = {
  LinearClient,
  AuthenticationLinearError,
  parseLinearError,
  LinearError
}

export function loadLinearSdk(): LinearSdkModule {
  return LINEAR_SDK_MODULE
}

// reauthorize: a login whose token Linear refused gets one new Authorization value, or null.
// onAuthResult: whether Linear accepted the credential in the end.
type LinearClientCreateOptions = LinearClientOptions & {
  reauthorize?: () => Promise<string | null>
  onAuthResult?: (accepted: boolean) => Promise<void>
}

function isAuthFailure(error: unknown): boolean {
  return parseLinearError(error) instanceof AuthenticationLinearError
}

export function createLinearClient({
  reauthorize,
  onAuthResult,
  ...options
}: LinearClientCreateOptions): LinearClient {
  const client = new LinearClient(options)
  const requestOptions = client.options
  // A token that expired (say, while the Mac slept) is refreshed and the call tried once more.
  const withLogin = <T>(run: () => Promise<T>) =>
    reauthorize
      ? async (): Promise<T> => {
          try {
            return await run()
          } catch (error) {
            const authorization = isAuthFailure(error) ? await reauthorize() : null
            if (authorization === null) {
              throw error
            }
            client.client.setHeader('Authorization', authorization)
            return await run()
          }
        }
      : run
  const withAuthResult = async <T>(run: () => Promise<T>): Promise<T> => {
    let result: T
    try {
      result = await run()
    } catch (error) {
      if (isAuthFailure(error)) {
        await onAuthResult?.(false)
      }
      throw error
    }
    await onAuthResult?.(true)
    return result
  }
  const request = client.client.request.bind(client.client)
  const rawRequest = client.client.rawRequest.bind(client.client)
  client.client.request = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ): Promise<Data> =>
    withAuthResult(() =>
      recoverLinearQuery(
        query,
        withLogin(() => request<Data, Variables>(query, variables, headers)),
        requestOptions
      )
    )
  client.client.rawRequest = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers'],
    signal?: AbortSignal
  ) => {
    const combinedSignal =
      requestOptions.signal && signal
        ? AbortSignal.any([requestOptions.signal, signal])
        : (signal ?? requestOptions.signal ?? undefined)
    const recoveryOptions = combinedSignal
      ? { ...requestOptions, signal: combinedSignal }
      : requestOptions
    return withAuthResult(() =>
      recoverLinearQuery(
        query,
        withLogin(() => rawRequest<Data, Variables>(query, variables, headers, combinedSignal)),
        recoveryOptions
      )
    )
  }
  return client
}
