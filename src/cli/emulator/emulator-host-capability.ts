import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'

/** Fails before sending when the host is too old: it would drop the new parameter and misbehave silently. */
export async function requireEmulatorHostCapability(
  client: RuntimeClient,
  capability: string,
  feature: string
): Promise<void> {
  const { runtime } = (await readReachableCliStatus(client)).result
  if (!runtime.reachable) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      `Orca could not check that the host supports ${feature}, so nothing was sent. Retry when it is reachable.`
    )
  }
  if (!runtime.capabilities?.includes(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host does not support ${feature}. Nothing was sent; update Orca on the host.`
    )
  }
}
