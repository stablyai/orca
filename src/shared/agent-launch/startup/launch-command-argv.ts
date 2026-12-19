// Why this narrow: any quote, backslash, `$`, glob or operator may change meaning once re-quoted, so such commands get no argv.
const PLAIN_WORD = /^[A-Za-z0-9_./:+,-][A-Za-z0-9_./:+,=-]*$/

/** The command as a program and its arguments, or null unless it is plain words split by single spaces. */
export function launchCommandArgv(command: string): string[] | null {
  // Why single spaces only: a newline, tab or other control character can separate commands, not words.
  const words = command.split(' ')
  return words.every((word) => PLAIN_WORD.test(word)) && !words[0].includes('=') ? words : null
}
