export const JOURNAL_KEY_BATCH_KEYS = 1_024
const JOURNAL_KEY_BATCH_BYTES = 2 ** 20

/**
 * The leading keys from `start` that one read names: 1..1,024 keys within 1 MiB of UTF-8. A single
 * larger key still goes alone, so no key that reads today is refused: that request is bounded only by
 * the caller's input, its history-items reply by the 16 MiB observation cap, and every reply by the
 * reader's 64 MiB reply guard.
 */
export function journalKeyBatch(keys: readonly string[], start: number): readonly string[] {
  let end = start
  let bytes = 0
  while (end < keys.length && end - start < JOURNAL_KEY_BATCH_KEYS) {
    bytes += Buffer.byteLength(keys[end]!, 'utf8')
    if (end > start && bytes > JOURNAL_KEY_BATCH_BYTES) {
      break
    }
    end++
  }
  return keys.slice(start, end)
}

export function* journalKeyBatches(keys: readonly string[]): Generator<readonly string[]> {
  for (let start = 0; start < keys.length;) {
    const batch = journalKeyBatch(keys, start)
    yield batch
    start += batch.length
  }
}
