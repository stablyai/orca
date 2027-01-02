import type { BrowserHostGenerationCounter } from './browser-host-generation-counter'
import type { BrowserHostLeaseReconnectController } from './browser-host-lease-reconnect'
import {
  assertBrowserHostLeaseAdmission,
  browserHostLeaseKey,
  type BrowserHostLeaseHandle,
  type BrowserHostLeaseState
} from './browser-host-lease-records'
import { snapshotBrowserHostPageInventory } from '../reconciliation/browser-host-page-inventory-snapshot'

import type { BrowserClientHostedPageInventory } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserHostCommandLedger } from '../commands/browser-host-command-ledger'
import { BrowserExecutionHostGrantRegistry } from './browser-execution-host-grant-registry'
import { sameInitializationTarget } from '../client-pages/browser-host-page-initialization-records'
import { createBrowserHostFence } from './browser-host-lease-fence'

export type BrowserHostLeaseAttachInput = {
  browserHostClientId: string
  connectionId: string
  pairedDeviceId: string
  hostCapabilities: readonly string[]
  pageCommandProtocolVersion?: 1
  pageInventoryProtocolVersion?: 1
  pageInventory?: readonly BrowserClientHostedPageInventory[]
  pageReconciliationProtocolVersion?: 1
  leaseReconnectProtocolVersion?: 1
  fileChannelProtocolVersion?: 1
  /** A teammate's computer: it hosts only the pages its own list opens there. */
  teammate?: boolean
}

function assertBrowserHostReconnectNegotiation(input: BrowserHostLeaseAttachInput): void {
  if (
    input.leaseReconnectProtocolVersion !== undefined &&
    input.leaseReconnectProtocolVersion !== 1
  ) {
    throw new Error('browser_host_reconnect_protocol_unsupported')
  }
  if (input.leaseReconnectProtocolVersion === 1 && input.pageInventoryProtocolVersion !== 1) {
    throw new Error('browser_host_reconnect_inventory_required')
  }
  if (
    input.pageReconciliationProtocolVersion !== undefined &&
    input.pageReconciliationProtocolVersion !== 1
  ) {
    throw new Error('browser_host_reconciliation_protocol_unsupported')
  }
  if (
    input.pageReconciliationProtocolVersion === 1 &&
    (input.pageCommandProtocolVersion !== 1 || input.pageInventoryProtocolVersion !== 1)
  ) {
    throw new Error('browser_host_reconciliation_protocol_dependencies_required')
  }
  if (input.fileChannelProtocolVersion !== undefined && input.fileChannelProtocolVersion !== 1) {
    throw new Error('browser_host_file_channel_protocol_unsupported')
  }
  if (input.fileChannelProtocolVersion === 1 && input.pageCommandProtocolVersion !== 1) {
    throw new Error('browser_host_file_channel_command_protocol_required')
  }
}

function createBrowserHostLeaseState(options: {
  authorityRuntimeId: string
  authorityEpoch: string
  generation: number
  input: BrowserHostLeaseAttachInput
  pageInventory: readonly BrowserClientHostedPageInventory[] | undefined
}): BrowserHostLeaseState {
  const { input } = options
  const state: BrowserHostLeaseState = {
    token: Symbol(input.browserHostClientId),
    connectionToken: Symbol(input.connectionId),
    connectionFence: createBrowserHostFence(),
    lease: Object.freeze({
      authorityRuntimeId: options.authorityRuntimeId,
      authorityEpoch: options.authorityEpoch,
      browserHostClientId: input.browserHostClientId,
      browserHostGeneration: options.generation,
      connectionId: input.connectionId,
      pairedDeviceId: input.pairedDeviceId,
      hostCapabilities: Object.freeze([...input.hostCapabilities]),
      ...(input.pageCommandProtocolVersion ? { pageCommandProtocolVersion: 1 as const } : {}),
      ...(options.pageInventory
        ? {
            pageInventoryProtocolVersion: 1 as const,
            pageInventory: options.pageInventory
          }
        : {}),
      ...(input.leaseReconnectProtocolVersion ? { leaseReconnectProtocolVersion: 1 as const } : {}),
      ...(input.pageReconciliationProtocolVersion
        ? { pageReconciliationProtocolVersion: 1 as const }
        : {}),
      ...(input.fileChannelProtocolVersion ? { fileChannelProtocolVersion: 1 as const } : {}),
      ...(input.teammate ? { teammate: true as const } : {})
    }),
    status: 'active',
    fence: createBrowserHostFence(),
    routes: new Set(),
    executionHostGrants: new BrowserExecutionHostGrantRegistry()
  }
  if (input.pageCommandProtocolVersion) {
    state.commandLedger = new BrowserHostCommandLedger({
      authority: {
        authorityRuntimeId: state.lease.authorityRuntimeId,
        authorityEpoch: state.lease.authorityEpoch,
        browserHostClientId: state.lease.browserHostClientId,
        browserHostGeneration: state.lease.browserHostGeneration,
        pageCommandProtocolVersion: 1,
        ...(state.lease.pageReconciliationProtocolVersion
          ? { pageReconciliationProtocolVersion: 1 as const }
          : {})
      }
    })
  }
  return state
}

export function attachBrowserHostLease(
  input: BrowserHostLeaseAttachInput,
  context: {
    authorityRuntimeId: string
    authorityEpoch: string
    leasesByKey: Map<string, BrowserHostLeaseState>
    reconnects: BrowserHostLeaseReconnectController
    generations: BrowserHostGenerationCounter
    retirePage(browserPageId: string): void
    observeInventory(
      state: BrowserHostLeaseState,
      inventory: readonly BrowserClientHostedPageInventory[] | undefined
    ): void
    fenceLease(state: BrowserHostLeaseState): void
  }
): BrowserHostLeaseHandle {
  const pageInventory = snapshotBrowserHostPageInventory(input)
  assertBrowserHostReconnectNegotiation(input)
  const key = browserHostLeaseKey(input)
  const existing = context.leasesByKey.get(key)
  assertBrowserHostLeaseAdmission(context.leasesByKey.values(), input, existing)
  const restored = existing ? context.reconnects.restore(existing, input, pageInventory) : undefined
  if (restored && existing) {
    const byPage = new Map(pageInventory?.map((page) => [page.browserPageId, page]))
    // Its page is gone, so the close is done; a fresh desktop would refuse the replay and end its lease.
    for (const close of existing.commandLedger?.unansweredAwayCloses() ?? []) {
      if (!sameInitializationTarget(close, byPage.get(close.browserPageId))) {
        context.retirePage(close.browserPageId)
      }
    }
    context.observeInventory(existing, pageInventory)
    return restored
  }
  const generation = context.generations.take('host')
  if (existing) {
    context.fenceLease(existing)
  }
  const state = createBrowserHostLeaseState({
    authorityRuntimeId: context.authorityRuntimeId,
    authorityEpoch: context.authorityEpoch,
    generation,
    input,
    pageInventory
  })
  context.leasesByKey.set(key, state)
  context.observeInventory(state, pageInventory)
  return context.reconnects.createHandle(state)
}
