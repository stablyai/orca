// Why this narrow: any quote, backslash, `$`, glob or operator may change meaning once re-quoted, so such commands get no argv.
const PLAIN_WORD = /^[A-Za-z0-9_./:+,-][A-Za-z0-9_./:+,=-]*$/

/** The command as a program and its arguments, or null unless every word is plain literal text. */
export function launchCommandArgv(command: string): string[] | null {
  const words = command.trim().split(/\s+/)
  return words.every((word) => PLAIN_WORD.test(word)) && !words[0].includes('=') ? words : null
}
