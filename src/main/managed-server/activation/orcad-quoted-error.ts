/** The error whose text another error quotes; beside it, as a `cause` would change retry ladders and telemetry. */
const quoted = new WeakMap<Error, Error>()

export function noteQuotedError<E extends Error>(error: E, source: Error | undefined): E {
  if (source) {
    quoted.set(error, source)
  }
  return error
}

export function quotedErrorOf(error: object): Error | undefined {
  return error instanceof Error ? quoted.get(error) : undefined
}

export function asQuotedError(error: unknown): { quotedError?: Error } {
  return error instanceof Error ? { quotedError: error } : {}
}
