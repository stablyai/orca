import { errorMessage } from '#shared/errors/error-message'

const DIAGNOSTIC_MESSAGE = /message: "((?:[^"\\]|\\.)*)"/
const MAX_MESSAGE = 300
const ESCAPE = /\\(?:u\{([0-9a-f]{1,6})\}|(.))/g
const CONTROLS: Record<string, string> = { n: '\n', r: '\r', t: '\t', 0: '' }

/** Undoes Rust's debug escapes, which the compiler's messages arrive in. */
function decoded(text: string): string {
  return text.replace(ESCAPE, (_all, code: string | undefined, char: string) =>
    code ? String.fromCodePoint(Number.parseInt(code, 16)) : (CONTROLS[char] ?? char)
  )
}

/** The first thing the compiler said, out of its debug text. */
export function typstErrorMessage(error: unknown): string {
  const raw = errorMessage(error)
  const quoted = DIAGNOSTIC_MESSAGE.exec(raw)?.[1]
  const message = quoted === undefined ? raw : decoded(quoted)
  return message.split('\n')[0].slice(0, MAX_MESSAGE)
}
