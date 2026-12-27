import { hostname, networkInterfaces } from 'node:os'
import { isLoopbackAddress } from '../../../shared/network/loopback-address'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { describeExternalManagerFailure } from './external-automation-manager-cache'
import { readLocalAutomationJson } from './external-manager-local-command'

function isThisMachine(host: string): boolean {
  return (
    isLoopbackAddress(host) ||
    host.toLowerCase() === hostname().toLowerCase() ||
    Object.values(networkInterfaces()).some((addresses) =>
      addresses?.some(({ address }) => address === host)
    )
  )
}

/** Throws when OpenClaw does not say which gateway it uses, so callers never assume a local one. */
export async function usesLocalOpenClawGateway(signal?: AbortSignal): Promise<boolean> {
  const { gateway } = await readLocalAutomationJson('openclaw', ['status', '--json'], signal)
  // Remote mode can reach its gateway through a loopback SSH tunnel, so the URL alone would look local.
  if (isPlainRecord(gateway) && gateway.mode === 'remote') {
    return false
  }
  if (
    !isPlainRecord(gateway) ||
    gateway.mode !== 'local' ||
    typeof gateway.url !== 'string' ||
    !URL.canParse(gateway.url)
  ) {
    throw new Error(describeExternalManagerFailure(null))
  }
  return isThisMachine(new URL(gateway.url).hostname.replace(/^\[|\]$/g, ''))
}
