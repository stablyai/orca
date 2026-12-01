/** A program pane's env: the caller's prepared map, the terminal's own identity, then deletions. The
 *  host process's env never fills a gap, so a key the caller left out stays out. */
export function programPtyEnvironment(
  env: Readonly<Record<string, string>> | undefined,
  envToDelete: readonly string[] | undefined,
  platform: NodeJS.Platform = process.platform
): Record<string, string> {
  const next: Record<string, string> = {
    ...env,
    TERM: env?.TERM || 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'Orca',
    TERM_PROGRAM_VERSION: process.env.ORCA_APP_VERSION ?? '0.0.0-dev'
  }
  const deleted = new Set(
    (envToDelete ?? []).map((key) => (platform === 'win32' ? key.toUpperCase() : key))
  )
  for (const key of Object.keys(next)) {
    if (deleted.has(platform === 'win32' ? key.toUpperCase() : key)) {
      delete next[key]
    }
  }
  return next
}
