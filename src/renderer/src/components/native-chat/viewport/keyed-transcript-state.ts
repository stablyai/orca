export type KeyedTranscriptState<T> = {
  key: string | undefined
  value: T
}

/** Preserve state identity when both transcript key and value are unchanged so React bails out. */
export function nextKeyedTranscriptState<T>(
  previous: KeyedTranscriptState<T>,
  key: string | undefined,
  value: T
): KeyedTranscriptState<T> {
  return previous.key === key && Object.is(previous.value, value) ? previous : { key, value }
}
