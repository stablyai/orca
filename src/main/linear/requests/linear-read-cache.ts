import type { LinearRawResponse } from '@linear/sdk'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'

const METADATA_TTL_MS = 30_000
const ISSUE_TTL_MS = 5_000
const readTtl = new Map([
  ['viewer', METADATA_TTL_MS],
  ['teams', METADATA_TTL_MS],
  ['OrcaLinearTeamStates', METADATA_TTL_MS],
  ['OrcaAgentLinearIssue', ISSUE_TTL_MS]
])

type Read = LinearRawResponse<unknown>
type Flight = { controller: AbortController; promise: Promise<Read>; readers: number }
const responses = new BoundedMap<string, { expiresAt: number; response: Read }>({
  maxEntries: 256,
  maxBytes: 8 * 1024 * 1024,
  sizeOf: ({ response }, key) =>
    Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(response.data))
})
const flights = new Map<string, Flight>()
const issueGenerations = new BoundedMap<string, number>({ maxEntries: 128 })
let nextIssueGeneration = 0

export function expireLinearIssues(scope: string): void {
  issueGenerations.set(scope, ++nextIssueGeneration)
}

function issueGeneration(scope: string): number {
  const generation = issueGenerations.get(scope)
  if (generation !== undefined) {
    return generation
  }
  expireLinearIssues(scope)
  return nextIssueGeneration
}

export function linearReadTtl(operation: string): number | undefined {
  return readTtl.get(operation)
}

export async function cachedLinearRead<Data>(
  scope: string,
  operation: string,
  query: string,
  variables: Record<string, unknown> | undefined,
  headerVariant: string | null,
  ttl: number,
  signal: AbortSignal | null | undefined,
  request: (signal: AbortSignal) => Promise<LinearRawResponse<Data>>
): Promise<LinearRawResponse<Data>> {
  signal?.throwIfAborted()
  const key = JSON.stringify([
    scope,
    operation === 'OrcaAgentLinearIssue' ? issueGeneration(scope) : null,
    query,
    variables,
    headerVariant
  ])
  const cached = responses.get(key)
  let response: Read
  if (cached && cached.expiresAt > Date.now()) {
    response = cached.response
  } else {
    responses.delete(key)
    let flight = flights.get(key)
    if (!flight) {
      const controller = new AbortController()
      const promise = request(controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) {
            responses.set(key, { expiresAt: Date.now() + ttl, response: result })
          }
          return result
        })
        .finally(() => {
          if (flights.get(key)?.controller === controller) {
            flights.delete(key)
          }
        })
      flight = { controller, promise, readers: 0 }
      flights.set(key, flight)
    }
    flight.readers++
    try {
      response = await waitForPromiseWithSignal(flight.promise, signal ?? undefined)
    } finally {
      if (--flight.readers === 0 && flights.get(key) === flight) {
        flights.delete(key)
        flight.controller.abort()
      }
    }
  }
  signal?.throwIfAborted()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the credential, entire document and variables select the matching SDK response.
  const result = response as LinearRawResponse<Data>
  return {
    ...result,
    data: structuredClone(result.data),
    extensions: structuredClone(result.extensions),
    headers: new Headers(result.headers)
  }
}
