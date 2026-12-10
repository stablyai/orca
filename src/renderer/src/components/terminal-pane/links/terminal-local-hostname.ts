// Why cached: xterm activates links inside mouseup, and the click's gesture state is gone before an IPC reply.
let localHostname = ''

/** xterm always hovers a link before activating it; re-read here since the OS can rename this machine. */
export function refreshLocalHostnameForLink(uri: string): void {
  if (!/^file:\/\/[^/]/i.test(uri)) {
    return
  }
  void window.api.app
    .getLocalHostname()
    .then((hostname) => {
      localHostname = hostname
    })
    .catch(() => {})
}

export function getCachedLocalHostname(): string {
  return localHostname
}
