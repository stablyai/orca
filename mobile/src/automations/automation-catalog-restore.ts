import type { QueryClient } from '@tanstack/react-query'
import { hostQueryKey, type HostQueryTarget } from '../query/host-query-key'
import { automationListSchema, type MobileAutomationRow } from './automation-reply-schema'

export type AutomationCatalog = {
  rows: MobileAutomationRow[]
  capabilities: readonly string[]
  // The connection the rows were read on.
  epoch: string | null
}

export const AUTOMATION_CATALOG_QUERY_FAMILY = 'automation.list'
// The paired desktop's list carries its SSH-owned automations too.
export const PAIRED_AUTOMATION_TARGET: HostQueryTarget = { exec: 'local' }
export const NO_AUTOMATION_CATALOG_INPUT = {}

/** Puts a copy the native shell kept from an earlier visit under the list's query, dated as it was read, so a
 *  page that opens offline lists something. Only a read on the connection replaces it: its epoch is null. */
export function restoreAutomationCatalog(
  queryClient: QueryClient,
  hostId: string,
  snapshot: { result: unknown; readAt: number }
): void {
  const queryKey = hostQueryKey(
    hostId,
    AUTOMATION_CATALOG_QUERY_FAMILY,
    PAIRED_AUTOMATION_TARGET,
    NO_AUTOMATION_CATALOG_INPUT
  )
  if (queryClient.getQueryData(queryKey) !== undefined) {
    return
  }
  const parsed = automationListSchema.safeParse(snapshot.result)
  if (parsed.success) {
    queryClient.setQueryData<AutomationCatalog>(
      queryKey,
      { rows: parsed.data, capabilities: [], epoch: null },
      { updatedAt: snapshot.readAt }
    )
  }
}
