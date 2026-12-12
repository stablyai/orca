// Fails closed until every daemon start answered launch relay listing and kept tool grants settled.

import { keptToolGrantsReady } from '../../../bots/tool-relay/kept-tool-grants'
import { isLazyRelayAdoptionIncomplete } from '../../../daemon/provider-relay/lazy-relay-daemon-host'
import { isNewerDaemonRelayClient } from '../../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import { areKeptProviderRelaysListed } from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'

export async function areKeptSharedToolCallersReady(): Promise<boolean> {
  const route = providerRelayRoute()
  if (!route) {
    return true
  }
  const clients = await route.all().catch(() => null)
  if (
    !clients ||
    isLazyRelayAdoptionIncomplete() ||
    clients.some((c) => isNewerDaemonRelayClient(c))
  ) {
    return false
  }
  if (!(await areKeptProviderRelaysListed(clients))) {
    return false
  }
  return await keptToolGrantsReady()
}
