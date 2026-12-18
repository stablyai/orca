import { StringDecoder } from 'node:string_decoder'
import { overlapSafeSecretMask } from '../../shared/observability/known-secret-redaction'

export type SecretOutputRedactor = { write: (chunk: Buffer) => string; end: () => string }

/** `table[i]`: length of the longest proper prefix of `value` that ends at `value[i]`. */
function prefixTable(value: string): Int32Array {
  const table = new Int32Array(value.length)
  for (let i = 1, k = 0; i < value.length; i += 1) {
    while (k > 0 && value[i] !== value[k]) {
      k = table[k - 1]!
    }
    if (value[i] === value[k]) {
      k += 1
    }
    table[i] = k
  }
  return table
}

export function createSecretOutputRedactor(name: string, value: string): SecretOutputRedactor {
  const decoder = new StringDecoder('utf8')
  const mask = overlapSafeSecretMask(name, value)
  const table = prefixTable(value)
  let pending = ''
  const flush = (text: string, final: boolean): string => {
    const parts: string[] = []
    let copiedThrough = 0
    let coverStart = -1
    let coverEnd = 0
    // One linear pass; overlapping occurrences merge into one masked stretch.
    let matched = 0
    for (let i = 0; value.length > 0 && i < text.length; i += 1) {
      while (matched > 0 && text[i] !== value[matched]) {
        matched = table[matched - 1]!
      }
      if (text[i] === value[matched]) {
        matched += 1
      }
      if (matched === value.length) {
        const start = i + 1 - value.length
        if (start >= coverEnd) {
          if (coverStart !== -1) {
            parts.push(text.slice(copiedThrough, coverStart), mask)
            copiedThrough = coverEnd
          }
          coverStart = start
        }
        coverEnd = i + 1
        matched = table[matched - 1]!
      }
    }
    if (coverStart !== -1) {
      parts.push(text.slice(copiedThrough, coverStart), mask)
      copiedThrough = coverEnd
    }
    // Hold back only an unmasked tail that could still begin the value; it waits for the next chunk.
    let keep = final ? 0 : matched
    while (keep > 0 && text.length - keep < coverEnd) {
      keep = table[keep - 1]!
    }
    pending = text.slice(text.length - keep)
    parts.push(text.slice(copiedThrough, text.length - keep))
    return parts.join('')
  }
  return {
    write: (chunk) => flush(pending + decoder.write(chunk), false),
    end: () => flush(pending + decoder.end(), true)
  }
}
