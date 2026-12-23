import type { WslHostConnector } from './wsl-host-connector-contract'

/**
 * Whether a focused host answers. Without a bridge in this process nothing answers yet, and focus
 * connects whatever the running list says, so the WSL round trip would only delay the connect.
 * Polls never use this: they must read the running list so they never boot a stopped distro (E9).
 */
export function focusReachability(
  connector: Pick<WslHostConnector, 'get' | 'reachability'>,
  record: { distro: string; environmentId: string }
): ReturnType<WslHostConnector['reachability']> {
  return connector.get(record.distro)
    ? connector.reachability(record.distro, record.environmentId)
    : Promise.resolve('unreachable')
}

/** A focus entry or a due automation: lifts a park and may boot the distro. */
export async function wakeWslHost(
  connector: WslHostConnector,
  record: { distro: string; environmentId: string },
  parked: Set<string>
): Promise<void> {
  parked.delete(record.environmentId)
  // No bridge in this process yet means nothing answers; skip the WSL round trip (#33110).
  if ((await focusReachability(connector, record)) !== 'available') {
    await connector.connect(record.distro)
  }
}
