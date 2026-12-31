/** Git for Windows reports a file another program holds open this way (possibly still exiting 0). */
const UNLINK_FAILURE = /unable to unlink (?:old )?'(.*)': [^\n]*$/gm

/** Paths git could not replace, from checkout stderr; git quotes them raw, apostrophes included. */
export function parseCheckoutSkippedPaths(stderr: string): string[] {
  return [...new Set([...stderr.matchAll(UNLINK_FAILURE)].map((match) => match[1]))]
}

const OVERWRITE_REFUSAL =
  /((?:Your local changes to the following files would be overwritten by checkout|The following untracked working tree files would be (?:overwritten|removed) by checkout|Updating the following directories would lose untracked files in them):)\r?\n((?:\t[^\n]*\n)+)/

/** Git's own refusal to replace local files, on one line with the first paths it lists. */
export function parseCheckoutOverwriteRefusal(stderr: string): string | null {
  const refusal = OVERWRITE_REFUSAL.exec(stderr)
  if (!refusal) {
    return null
  }
  const paths = [...refusal[2].matchAll(/^\t(.+)$/gm)].map((match) => match[1])
  return `${refusal[1]} ${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ', …' : ''}`
}
