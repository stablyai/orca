// Loopback and wildcard binds are all reachable as localhost from the SSH host.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::'])
const IPV4_LOOPBACK = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/

export function portForwardRemoteHost(host: string | undefined): string {
  if (!host || LOOPBACK_HOSTS.has(host) || IPV4_LOOPBACK.test(host)) {
    return 'localhost'
  }
  return host
}

/** Matches a detected listener to an existing forward across loopback aliases. */
export function portForwardKey(host: string | undefined, port: number): string {
  return `${portForwardRemoteHost(host)}:${port}`
}
