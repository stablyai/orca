import { StringDecoder } from 'node:string_decoder'
import {
  overlapSafeSecretMask,
  secretPrefixTable
} from '../../shared/observability/known-secret-redaction'

export type SecretOutputRedactor = { write: (chunk: Buffer) => string; end: () => string }

export function createSecretOutputRedactor(name: string, value: string): SecretOutputRedactor {
  const decoder = new StringDecoder('utf8')
  const mask = overlapSafeSecretMask(name, value)
  const table = secretPrefixTable(value)
  // Stream offsets: `held` is unreleased text from `heldStart`; [coverStart, coverEnd) is the
  // masked stretch a later overlapping match, in this chunk or the next, can still extend.
  let held = ''
  let heldStart = 0
  let seen = 0
  let matched = 0
  let coverStart = -1
  let coverEnd = 0
  const release = (through: number): string => {
    const out = held.slice(0, through - heldStart)
    held = held.slice(through - heldStart)
    heldStart = through
    return out
  }
  const closeCover = (): string => {
    release(coverEnd)
    coverStart = -1
    return mask
  }
  const flush = (text: string, final: boolean): string => {
    const parts: string[] = []
    held += text
    for (let i = 0; value.length > 0 && i < text.length; i += 1) {
      while (matched > 0 && text[i] !== value[matched]) {
        matched = table[matched - 1]!
      }
      if (text[i] === value[matched]) {
        matched += 1
      }
      if (matched === value.length) {
        const end = seen + i + 1
        const start = end - value.length
        if (coverStart !== -1 && start >= coverEnd) {
          parts.push(closeCover())
        }
        if (coverStart === -1) {
          parts.push(release(start))
          coverStart = start
        }
        coverEnd = end
        matched = table[matched - 1]!
      }
    }
    seen += text.length
    // The longest partial match starts earliest, so once it starts past the cover nothing extends it.
    if (coverStart !== -1 && (final || seen - matched >= coverEnd)) {
      parts.push(closeCover())
    }
    if (coverStart !== -1) {
      release(coverEnd)
    } else {
      parts.push(release(final ? seen : seen - matched))
    }
    return parts.join('')
  }
  return {
    write: (chunk) => flush(decoder.write(chunk), false),
    end: () => flush(decoder.end(), true)
  }
}
