/**
 * Node dials every address a host name resolves to (`localhost` gives ::1 and 127.0.0.1); when all
 * fail it reports an AggregateError with an empty message, which surfaces as a bare "AggregateError".
 * Name each address's failure instead, keeping the code and ssh2 level that classification reads.
 */
export function withMultiAddressConnectDetail(err: Error): Error {
  if (!(err instanceof AggregateError) || err.message) {
    return err
  }
  const attempts = err.errors.filter((inner): inner is Error => inner instanceof Error)
  if (attempts.length === 0) {
    return err
  }
  const detail = new Error(attempts.map((attempt) => attempt.message).join('; '), { cause: err })
  const code = 'code' in err ? err.code : undefined
  const level = 'level' in err ? err.level : undefined
  return Object.assign(detail, {
    ...(code !== undefined ? { code } : {}),
    ...(level !== undefined ? { level } : {})
  })
}
