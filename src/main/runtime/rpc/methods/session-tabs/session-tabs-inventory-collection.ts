import { SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { projectSessionTabsForClient } from './session-tabs-client-projection'
import { budgetMobileSessionTabsInventoryReply } from './session-tabs-mobile-sender-budget'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RpcContext } from '../../core'

export type SessionTabsInventory = {
  snapshots: RuntimeMobileSessionTabsResult[]
  authoritative?: true
}

function isLocalDesktopRenderer(context: RpcContext): boolean {
  return (
    context.caller?.kind === 'desktop' &&
    context.clientId === 'desktop-renderer' &&
    context.pairedDeviceId === undefined &&
    context.callerScope === undefined
  )
}

export async function collectSessionTabsInventory(
  context: RpcContext,
  includeChangeSequence = false,
  options?: { includeAgentSenders?: boolean }
): Promise<{
  inventory: SessionTabsInventory
  changeSequence: number
}> {
  const { runtime, pairedDeviceId, signal } = context
  // Census failure reuses its scan without authority, never collecting twice.
  if (!includeChangeSequence) {
    const inventory = runtime.sessionTabsInventory.supportsAuthority()
      ? options
        ? await runtime.sessionTabsInventory.listInventory(pairedDeviceId, signal, options)
        : await runtime.sessionTabsInventory.listInventory(pairedDeviceId, signal)
      : {
          snapshots: options
            ? await runtime.sessionTabsInventory.listAll(pairedDeviceId, options)
            : await runtime.sessionTabsInventory.listAll(pairedDeviceId)
        }
    return { inventory, changeSequence: 0 }
  }
  const collected = runtime.sessionTabsInventory.supportsAuthority()
    ? await runtime.sessionTabsInventory.listInventoryWithChangeSequence(pairedDeviceId, signal)
    : await runtime.sessionTabsInventory.listAllWithChangeSequence(pairedDeviceId)
  return {
    inventory: collected,
    changeSequence: collected.changeSequence
  }
}

export function clientUnderstandsAuthoritativeInventory(context: RpcContext): boolean {
  return (
    context.clientCapabilities?.includes(
      SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY
    ) === true
  )
}

function projectInventory(
  inventory: SessionTabsInventory,
  context: RpcContext
): SessionTabsInventory {
  return {
    snapshots: inventory.snapshots.map((snapshot) =>
      projectSessionTabsForClient(
        snapshot,
        context.clientKind,
        context.clientCapabilities,
        context.runtime
      )
    ),
    ...(inventory.authoritative && clientUnderstandsAuthoritativeInventory(context)
      ? { authoritative: true as const }
      : {})
  }
}

export async function listSessionTabsInventory(context: RpcContext): Promise<SessionTabsInventory> {
  // The local desktop renderer gets agent senders from syncWindowGraph, not listAll.
  const options = isLocalDesktopRenderer(context) ? { includeAgentSenders: false } : undefined
  const result = projectInventory(
    (await collectSessionTabsInventory(context, false, options)).inventory,
    context
  )
  if (context.signal?.aborted) {
    throw new Error('client_disconnected')
  }
  context.runtime.observeClientHostedPageSnapshots?.(result.snapshots, context.pairedDeviceId)
  return budgetMobileSessionTabsInventoryReply(
    result,
    context.clientKind,
    context.requestId,
    context.clientCapabilities,
    context.pairedDeviceParentId
  )
}
