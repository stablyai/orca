// The host's word on local webhooks, beside bot-catalog.ts's other host facts.
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { useCatalogRead } from './bot-catalog'
import { readBotWebhooksLocal } from './bot-catalog-snapshot'

/** Whether the host takes webhooks itself (local webhooks), so they need no Orca Cloud sign-in. */
export function useBotWebhooksLocal(hostId: ExecutionHostId | null): boolean {
  return useCatalogRead((): boolean => (hostId ? readBotWebhooksLocal(hostId) : false))
}
