// Loopback and wildcard binds are all reachable as localhost from the SSH host.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::'])

/** A typed host keeps no case, brackets or root dot: 'LOCALHOST', '[::1]' and 'localhost.' are all localhost. */
export function portForwardRemoteHost(host: string | undefined): string {
  const normalized = host
    ?.trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (!normalized || LOOPBACK_HOSTS.has(normalized)) {
    return 'localhost'
  }
  return normalized
}

/** Matches a detected listener to an existing forward across loopback aliases. */
export function portForwardKey(host: string | undefined, port: number): string {
  return `${portForwardRemoteHost(host)}:${port}`
}
