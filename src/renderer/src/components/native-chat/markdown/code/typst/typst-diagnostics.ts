const DIAGNOSTIC_MESSAGE = /message: "((?:[^"\\]|\\.)*)"/
const MAX_MESSAGE = 300

/** The first thing the compiler said, out of its debug text. */
export function typstErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const message = DIAGNOSTIC_MESSAGE.exec(raw)?.[1].replaceAll('\\"', '"') ?? raw
  return message.startsWith('failed to load package')
    ? 'packages are not available'
    : message.split('\n')[0].slice(0, MAX_MESSAGE)
}
