/**
 * The one pending re-list after a daemon didn't answer the launch pass, so kept agents' fronts get
 * served without waiting for a chat launch; a few at most, then only launches ask again.
 */
let relist: ReturnType<typeof setTimeout> | null = null
let relistsLeft = 3

export function scheduleProviderRelayRelist(delayMs: number, again: () => void): void {
  if (relist || relistsLeft <= 0) {
    return
  }
  relistsLeft -= 1
  relist = setTimeout(() => {
    relist = null
    again()
  }, delayMs)
  relist.unref()
}
