import { networkInterfaces } from 'node:os'
import { isLoopbackAddress } from '../../../shared/network/loopback-address'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `openclaw status --json` clearly names another machine's gateway; an unknown format does not. */
export function isRemoteOpenClawGateway(statusJson: string): boolean {
  let status: unknown
  try {
    status = JSON.parse(statusJson)
  } catch {
    return false
  }
  const gateway = isRecord(status) ? status.gateway : null
  if (!isRecord(gateway)) {
    return false
  }
  // Remote mode can reach its gateway through a loopback SSH tunnel, so the URL alone would look local.
  if (gateway.mode === 'remote') {
    return true
  }
  if (typeof gateway.url !== 'string' || !URL.canParse(gateway.url)) {
    return false
  }
  const host = new URL(gateway.url).hostname.replace(/^\[|\]$/g, '')
  return (
    !isLoopbackAddress(host) &&
    !Object.values(networkInterfaces()).some((addresses) =>
      addresses?.some(({ address }) => address === host)
    )
  )
}
