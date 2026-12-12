import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { e2eConfig } from '@/app-shell/startup/e2e-config'

type BrowserCreationFaultSnapshot = {
  armed: boolean
  capabilityRejectionArmed: boolean
  createdPageId: string | null
  preparationArmed: boolean
  preparationReached: boolean
  suppressedPageIds: string[]
}

type BrowserCreationSettlement =
  | { status: 'fulfilled'; created: boolean }
  | { status: 'rejected'; error: string }

type BrowserCreationFaultApi = {
  arm: () => void
  armCapabilityRejection: () => void
  armInventoryRpcFailure: () => void
  armPreparation: () => void
  armSettlement: () => void
  release: () => boolean
  releasePreparation: () => boolean
  reset: () => void
  snapshot: () => BrowserCreationFaultSnapshot
  takeInventoryRpcFailure: () => string | null
  waitForSettlement: () => Promise<BrowserCreationSettlement>
}

type BrowserCreationFaultWindow = Window & {
  __webRuntimeBrowserCreationFault?: BrowserCreationFaultApi
}

let armed = false
let capabilityRejectionArmed = false
let createdPageId: string | null = null
let failNextReconciliation = false
let failNextInventoryRpc = false
let releaseCreatedPage: (() => void) | null = null
let createdPageBarrier: Promise<void> | null = null
let preparationArmed = false
let preparationReached = false
let releasePreparationBarrier: (() => void) | null = null
let preparationBarrier: Promise<void> | null = null
let settleCreation: ((settlement: BrowserCreationSettlement) => void) | null = null
let creationSettlement: Promise<BrowserCreationSettlement> | null = null
const suppressedPageIds = new Set<string>()
const MAX_SUPPRESSED_PAGE_IDS = 128

function rejectPendingCreationSettlement(error: string): void {
  settleCreation?.({ status: 'rejected', error })
}

function resetFault(): void {
  releaseCreatedPage?.()
  releasePreparationBarrier?.()
  preparationArmed = false
  preparationReached = false
  releasePreparationBarrier = null
  preparationBarrier = null
  armed = false
  capabilityRejectionArmed = false
  createdPageId = null
  failNextReconciliation = false
  failNextInventoryRpc = false
  releaseCreatedPage = null
  createdPageBarrier = null
  rejectPendingCreationSettlement('E2E browser creation settlement reset')
  settleCreation = null
  creationSettlement = null
  suppressedPageIds.clear()
}

const ENABLE_BROWSER_CREATION_E2E_FAULT =
  import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'

function exposeFaultApi(): void {
  if (
    !ENABLE_BROWSER_CREATION_E2E_FAULT ||
    !e2eConfig.exposeStore ||
    typeof window === 'undefined'
  ) {
    return
  }
  const target = window as BrowserCreationFaultWindow
  target.__webRuntimeBrowserCreationFault ??= {
    arm: () => {
      resetFault()
      armed = true
      createdPageBarrier = new Promise<void>((resolve) => {
        releaseCreatedPage = resolve
      })
    },
    armCapabilityRejection: () => {
      resetFault()
      capabilityRejectionArmed = true
    },
    armInventoryRpcFailure: () => {
      failNextInventoryRpc = true
    },
    // Preparation is a separate pre-create round-trip; a post-create barrier cannot exercise user actions during it.
    armPreparation: () => {
      resetFault()
      preparationArmed = true
      preparationBarrier = new Promise<void>((resolve) => {
        releasePreparationBarrier = resolve
      })
    },
    armSettlement: () => {
      rejectPendingCreationSettlement('E2E browser creation settlement superseded')
      creationSettlement = new Promise<BrowserCreationSettlement>((resolve) => {
        settleCreation = resolve
      })
    },
    release: () => {
      if (!armed || !createdPageId || !releaseCreatedPage) {
        return false
      }
      failNextReconciliation = true
      const release = releaseCreatedPage
      releaseCreatedPage = null
      release()
      return true
    },
    releasePreparation: () => {
      if (!preparationArmed || !releasePreparationBarrier) {
        return false
      }
      const release = releasePreparationBarrier
      releasePreparationBarrier = null
      release()
      return true
    },
    reset: resetFault,
    snapshot: () => ({
      armed,
      capabilityRejectionArmed,
      createdPageId,
      preparationArmed,
      preparationReached,
      suppressedPageIds: [...suppressedPageIds]
    }),
    takeInventoryRpcFailure: () => {
      if (!failNextInventoryRpc) {
        return null
      }
      failNextInventoryRpc = false
      return 'e2e_forced_inventory_rpc_failure'
    },
    waitForSettlement: async () => {
      if (!creationSettlement) {
        throw new Error('E2E browser creation settlement was not armed')
      }
      return creationSettlement
    }
  }
}

if (ENABLE_BROWSER_CREATION_E2E_FAULT) {
  exposeFaultApi()
}

export function throwIfE2eWebRuntimeBrowserCapabilityUnavailable(): void {
  if (!ENABLE_BROWSER_CREATION_E2E_FAULT || !e2eConfig.exposeStore || !capabilityRejectionArmed) {
    return
  }
  capabilityRejectionArmed = false
  throw new Error('E2E forced browser capability rejection')
}

export async function pauseAfterE2eWebRuntimeBrowserCreate(remotePageId: string): Promise<void> {
  if (!ENABLE_BROWSER_CREATION_E2E_FAULT || !e2eConfig.exposeStore) {
    return
  }
  // Record before checking the barrier arm so null proves no page was created even in unarmed journeys.
  createdPageId = remotePageId
  if (!armed || !createdPageBarrier) {
    return
  }
  await createdPageBarrier
}

export async function pauseDuringE2eWebRuntimeBrowserClientHostPreparation(): Promise<void> {
  if (
    !ENABLE_BROWSER_CREATION_E2E_FAULT ||
    !e2eConfig.exposeStore ||
    !preparationArmed ||
    !preparationBarrier
  ) {
    return
  }
  preparationReached = true
  await preparationBarrier
}

export function throwIfE2eWebRuntimeBrowserReconciliationFails(): void {
  if (!ENABLE_BROWSER_CREATION_E2E_FAULT || !e2eConfig.exposeStore || !failNextReconciliation) {
    return
  }
  failNextReconciliation = false
  throw new Error('E2E forced session-tabs reconciliation timeout')
}

export function suppressE2eWebRuntimeBrowserSnapshot(
  snapshot: RuntimeMobileSessionTabsResult
): boolean {
  if (!ENABLE_BROWSER_CREATION_E2E_FAULT || !e2eConfig.exposeStore || !armed) {
    return false
  }
  const pageIds = snapshot.tabs.flatMap((tab) =>
    tab.type === 'browser' && tab.browserPageId ? [tab.browserPageId] : []
  )
  for (const pageId of pageIds) {
    if (suppressedPageIds.size >= MAX_SUPPRESSED_PAGE_IDS) {
      break
    }
    suppressedPageIds.add(pageId)
  }
  return pageIds.length > 0
}
