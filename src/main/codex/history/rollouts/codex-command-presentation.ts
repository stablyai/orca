import {
  bearerValueAfterEncodedSpace,
  bearerValueAfterEscape
} from '#shared/observability/redactor'
import { replaceSecretKeys } from '#shared/observability/secret-key-shapes'

const WORD = String.raw`\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}`
const BOUNDARY = `(?<![${WORD}])`
const END_BOUNDARY = `(?![${WORD}])`
const BEARER = new RegExp(
  `${BOUNDARY}[Bb][Ee][Aa][Rr][Ee][Rr][ \\t]+[A-Za-z0-9._~+/-]{16,}=*`,
  'gu'
)
const BEARER_VALUE_AFTER_ESCAPE = bearerValueAfterEscape(String.raw`[ \t]`, 16)
const BEARER_VALUE_AFTER_ENCODED_SPACE = bearerValueAfterEncodedSpace(16)
const SK_KEY =
  /(?<![A-Za-z0-9-])sk-(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}/g
// Looser than the shared key list, which runs first.
const GITHUB_TOKEN = new RegExp(
  `${BOUNDARY}(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})${END_BOUNDARY}`,
  'gu'
)
const ASSIGNMENT = new RegExp(
  `${BOUNDARY}(api[_-]?key|token|secret|password)${END_BOUNDARY}(\\p{White_Space}*[:=]\\p{White_Space}*)(["']?)[^\\p{White_Space}"']{8,}`,
  'giu'
)

export function redactCodexCommand(text: string): string {
  // Bearer first: a marker inside its value would cut it short.
  return replaceSecretKeys(
    text
      .replace(BEARER, 'Bearer [REDACTED_SECRET]')
      .replace(BEARER_VALUE_AFTER_ESCAPE, '$1[REDACTED_SECRET]'),
    () => '[REDACTED_SECRET]'
  )
    .replace(SK_KEY, '[REDACTED_SECRET]')
    .replace(GITHUB_TOKEN, '[REDACTED_SECRET]')
    .replace(ASSIGNMENT, '$1$2$3[REDACTED_SECRET]')
    .replace(BEARER_VALUE_AFTER_ENCODED_SPACE, '[REDACTED_SECRET]')
}

// Match the provider's shlex 1.3 presentation, including its greedy mixed-quote chunks.
function quoteWord(word: string): string {
  if (!word) {
    return "''"
  }
  let output = ''
  for (let start = 0; start < word.length;) {
    let allowed = word[start] === '^' ? 2 : 7
    let end = start + (word[start] === '^' ? 1 : 0)
    while (end < word.length) {
      const char = word[end]!
      let next = allowed
      if (!/^[A-Za-z0-9+./:@\]_-]$/.test(char)) {
        next &= ~1
      }
      if ("'^\\".includes(char)) {
        next &= ~2
      }
      if ('`$!^'.includes(char)) {
        next &= ~4
      }
      if (!next) {
        break
      }
      allowed = next
      end++
    }
    const chunk = word.slice(start, end)
    output +=
      allowed & 1 ? chunk : allowed & 2 ? `'${chunk}'` : `"${chunk.replace(/["\\]/g, '\\$&')}"`
    start = end
  }
  return output
}

export function codexCommandPresentation(argv: readonly string[]): string {
  return redactCodexCommand(
    argv.some((word) => word.includes('\0'))
      ? '<command included NUL byte>'
      : argv.map(quoteWord).join(' ')
  )
}
