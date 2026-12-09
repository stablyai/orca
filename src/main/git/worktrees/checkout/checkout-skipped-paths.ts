/** Git for Windows reports a file another program holds open this way (possibly still exiting 0). */
const UNLINK_FAILURE = /unable to unlink (?:old )?'(.*)': [^\n]*$/gm

/** Paths git could not replace, from checkout stderr; git quotes them raw, apostrophes included. */
export function parseCheckoutSkippedPaths(stderr: string): string[] {
  return [...new Set([...stderr.matchAll(UNLINK_FAILURE)].map((match) => match[1]))]
}

const OVERWRITTEN_PATHS =
  /(?:files would be overwritten by checkout|directories would lose untracked files in them):\n((?:\t[^\n]*\n)+)/

/** Files and directories Git refused to replace, from checkout stderr (it lists ignored ones as untracked). */
export function parseCheckoutOverwrittenPaths(stderr: string): string[] {
  const block = OVERWRITTEN_PATHS.exec(stderr)?.[1] ?? ''
  return block
    .split('\n')
    .map((line) => line.slice(1))
    .filter((path) => path !== '' && path !== '...')
}
