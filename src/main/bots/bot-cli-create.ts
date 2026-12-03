// Whether this host's own `orca` CLI may create a bot outright, instead of only proposing one as a card.
// Off unless the owner opted in: Settings › Bots on desktop, or `orca serve --allow-cli-bot-create` on a
// headless host. A paired CLI never qualifies, whatever this says.
let serveOptIn = false

/** Set once at serve startup from `--allow-cli-bot-create`; never read from a request. */
export function setServeCliBotCreateAllowed(allowed: boolean): void {
  serveOptIn = allowed
}

export function serveCliBotCreateAllowed(): boolean {
  return serveOptIn
}

/** The owner's desktop switch, or this serve process's flag. */
export function cliBotCreateOptedIn(
  settings: { allowCliBotCreate?: boolean } | undefined
): boolean {
  return serveOptIn || settings?.allowCliBotCreate === true
}

/** Test seam: the flag is process-wide, so a test restores it rather than leaking into the next file. */
export function resetServeCliBotCreateAllowed(): void {
  serveOptIn = false
}
