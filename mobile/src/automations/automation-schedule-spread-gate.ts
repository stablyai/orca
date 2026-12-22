import {
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE
} from '../../../src/shared/automations/automation-runtime-capabilities'
import type { AutomationDraft } from './automation-draft'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hostConnectionEpoch } from '../query/host-status-query'
import { readViewBase } from '../query/host-read-client'

/** The catalog snapshot a gated write must still be current against, and its fresh-status proof. */
export type ScheduleSpreadSnapshotGuard = {
  isCurrentSnapshot: () => boolean
  assertSnapshotHostCurrent: (client: RpcClient, needsOptOut: boolean) => Promise<void>
}

export class AutomationScheduleSpreadUpdateRequiredError extends Error {
  constructor() {
    super(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE)
    this.name = 'AutomationScheduleSpreadUpdateRequiredError'
  }
}

/**
 * Older hosts strip the opt-out, so a true draft (or an explicit false clearing a saved true)
 * must refuse visibly instead of saving spread. Support is only evidenced by a capability list
 * from the current connection's snapshot; a stale snapshot's list proves nothing about this host.
 */
export function assertAutomationDraftScheduleSpreadSupported(
  draft: { skipScheduleSpread?: boolean },
  capabilities: readonly string[],
  options: { snapshotCurrent?: boolean; previousSkipScheduleSpread?: boolean } = {}
): void {
  const supported =
    (options.snapshotCurrent ?? true) &&
    capabilities.includes(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY)
  const clearsSavedOptOut =
    draft.skipScheduleSpread === false && options.previousSkipScheduleSpread === true
  if (!supported && (draft.skipScheduleSpread === true || clearsSavedOptOut)) {
    throw new AutomationScheduleSpreadUpdateRequiredError()
  }
}

/**
 * A relayed server can restart without this connection's epoch changing, so a gated write must
 * land on the runtime the capability snapshot was read from, proved by a fresh status read.
 */
export function assertScheduleSpreadWriteHostCurrent(
  snapshotRuntimeId: string | undefined,
  fresh: { runtimeId?: string; capabilities: readonly string[] } | null
): void {
  if (
    !fresh ||
    fresh.runtimeId !== snapshotRuntimeId ||
    !fresh.capabilities.includes(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY)
  ) {
    throw new AutomationScheduleSpreadUpdateRequiredError()
  }
}

export type ScheduleSpreadAuthoritySnapshot = {
  client: RpcClient | null
  epoch: number
  connectionEpoch: string
}

/** Captures the client identity and connection epoch a gated write was admitted under. */
export function captureScheduleSpreadAuthority(
  client: RpcClient,
  latestClient: { current: RpcClient | null },
  epoch: { current: number }
): ScheduleSpreadAuthoritySnapshot {
  return {
    client: latestClient.current,
    epoch: epoch.current,
    connectionEpoch: hostConnectionEpoch(readViewBase(client))
  }
}

/** Refuses when the logical client migrated while the fresh-status read was in flight. */
export function assertScheduleSpreadAuthorityCurrent(
  client: RpcClient,
  latestClient: { current: RpcClient | null },
  epoch: { current: number },
  captured: ScheduleSpreadAuthoritySnapshot
): void {
  if (
    latestClient.current !== client ||
    latestClient.current !== captured.client ||
    epoch.current !== captured.epoch ||
    hostConnectionEpoch(readViewBase(client)) !== captured.connectionEpoch
  ) {
    throw new AutomationScheduleSpreadUpdateRequiredError()
  }
}

/**
 * A create retry resends the params cached at the first submission, which later draft edits do
 * not change: gate the cached payload actually being sent, and the current draft, as they stand.
 */
export function assertAutomationCreateRetryScheduleSpreadSupported(
  cachedParams: { skipScheduleSpread?: boolean },
  currentDraft: Pick<AutomationDraft, 'skipScheduleSpread'>,
  capabilities: readonly string[],
  snapshotCurrent = true
): void {
  assertAutomationDraftScheduleSpreadSupported(cachedParams, capabilities, { snapshotCurrent })
  assertAutomationDraftScheduleSpreadSupported(currentDraft, capabilities, { snapshotCurrent })
}
