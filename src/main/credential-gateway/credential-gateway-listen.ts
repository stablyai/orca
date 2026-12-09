const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', ''])

export function parseCredentialGatewayListen(
  value: string | undefined
): { host: string; port: number } | null {
  const match = value?.trim().match(/^(\[[0-9a-fA-F:]+\]|[0-9a-zA-Z.-]+):(\d{1,5})$/)
  const port = match ? Number(match[2]) : Number.NaN
  const host = match ? match[1].replace(/^\[|\]$/g, '') : ''
  if (!match || WILDCARD_HOSTS.has(host) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return null
  }
  return { host, port }
}

/** `ORCA_CREDENTIAL_GATEWAY_LISTEN` as a comma-separated list (tailnet and LAN); null if any is invalid. */
export function parseCredentialGatewayListenList(
  value: string | undefined
): { host: string; port: number }[] | null {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const parsed = entries.map((entry) => parseCredentialGatewayListen(entry))
  return parsed.length > 0 && parsed.every((entry) => entry !== null)
    ? parsed.filter((entry): entry is { host: string; port: number } => entry !== null)
    : null
}
