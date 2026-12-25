import {
  BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY,
  BrowserClientProfileMetadata
} from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import type { BrowserClientAutomationResult as BrowserClientHostCommandResult } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import type { BrowserHostLeaseRegistry } from '../leases/browser-host-lease-registry'
import type { RuntimeBrowserClientPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import type { BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import { requireBrowserHostLeaseStateByGeneration } from '../leases/browser-host-lease-state-resolution'
import type {
  BrowserClientPageAuthority,
  BrowserHostPagePlacementRegistry
} from '../reconciliation/browser-host-page-placement'
import {
  clientPageCreationTimeout,
  waitForClientPageCreationResult,
  type BrowserClientPageExecutionHostGrant
} from '../client-pages/browser-host-client-page-creation'
import { closeUncommittedClientPage } from '../client-pages/browser-host-uncommitted-client-page'

const pendingByPlacements = new WeakMap<
  BrowserHostPagePlacementRegistry,
  Map<string, RuntimeBrowserClientPlacement>
>()

export function pendingBrowserHostProfileSwitches(
  placements: BrowserHostPagePlacementRegistry
): Map<string, RuntimeBrowserClientPlacement> {
  let pending = pendingByPlacements.get(placements)
  if (!pending) {
    pending = new Map()
    pendingByPlacements.set(placements, pending)
  }
  return pending
}

export async function switchBrowserHostClientProfile(
  authority: BrowserClientPageAuthority,
  metadata: BrowserClientProfileMetadata,
  input: {
    timeoutMs?: number
    registry: Pick<BrowserHostLeaseRegistry, 'requireClientPage'>
    leasesByKey: ReadonlyMap<string, BrowserHostLeaseState>
    placements: BrowserHostPagePlacementRegistry
    grants: Map<string, BrowserClientPageExecutionHostGrant>
    /** The client retired the old guest, so its transfers can never finish under the new generation. */
    onCommitted?: (browserPageId: string, replacedPageHostGeneration: number) => void
    /** A switch the caller already saw time out, committed once the client finished it. */
    onLateCommit?: (placement: RuntimeBrowserClientPlacement) => void
  }
) {
  const timeoutMs = clientPageCreationTimeout(input.timeoutMs)
  const profile = BrowserClientProfileMetadata.parse(metadata)
  const expected = input.registry.requireClientPage(authority)
  const state = requireBrowserHostLeaseStateByGeneration(
    authority.authorityEpoch,
    input.leasesByKey,
    expected
  )
  const lease = state.lease
  if (
    !lease.hostCapabilities.includes(BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY) ||
    lease.browserHostGeneration !== expected.browserHostGeneration ||
    lease.pageReconciliationProtocolVersion !== 1
  ) {
    throw new Error('browser_host_profile_switch_unsupported')
  }
  const ledger = state.commandLedger
  const grant = input.grants.get(authority.browserPageId)
  if (!ledger || !grant || grant.placement !== expected) {
    throw new Error('browser_page_placement_stale')
  }
  const reservation = input.placements.reserveNewClientPage(authority.browserPageId, expected)
  let completed = false
  let resultPending: Promise<BrowserClientHostCommandResult> | undefined
  const retirePlacement = () => {
    if (input.placements.getPlacement(authority.browserPageId) === expected) {
      input.placements.completePageRetirement(
        input.placements.beginPageRetirement(authority.browserPageId, expected)
      )
    }
  }
  // Held grants would block recreation after retirement.
  const releaseGrant = () => {
    if (input.grants.get(authority.browserPageId) === grant) {
      input.grants.delete(authority.browserPageId)
      grant.release()
    }
  }
  const closeSettledReplacement = () => {
    try {
      ledger.advancePageGeneration(
        authority.browserPageId,
        expected.pageHostGeneration,
        reservation.placement.pageHostGeneration
      )
      closeUncommittedClientPage(state, authority.browserPageId, reservation.placement)
    } catch {
      // A fenced lease or a newer reconciliation owns cleanup now.
    }
  }
  const pending = pendingBrowserHostProfileSwitches(input.placements)
  pending.set(authority.browserPageId, reservation.placement)
  const forgetPending = () => {
    if (pending.get(authority.browserPageId) === reservation.placement) {
      pending.delete(authority.browserPageId)
    }
  }
  const commit = () => {
    input.registry.requireClientPage(authority)
    const placement = input.placements.commitClientPageReplacement(reservation, expected)
    ledger.advancePageGeneration(
      authority.browserPageId,
      expected.pageHostGeneration,
      placement.pageHostGeneration
    )
    input.grants.set(authority.browserPageId, { ...grant, placement })
    input.onCommitted?.(authority.browserPageId, expected.pageHostGeneration)
    return placement
  }
  const retireSwitchedPage = () => {
    input.placements.cancelClientPageReservation(reservation)
    retirePlacement()
    closeSettledReplacement()
    releaseGrant()
  }
  try {
    const issued = ledger.issue({
      browserPageId: authority.browserPageId,
      pageHostGeneration: expected.pageHostGeneration,
      resultAdmission: 'reserved-page',
      command: {
        type: 'switchProfile',
        profile,
        nextPageHostGeneration: reservation.placement.pageHostGeneration
      }
    })
    resultPending = issued.result
    const result = await waitForClientPageCreationResult(issued.result, timeoutMs)
    resultPending = undefined
    completed = result.status === 'completed'
    if (result.status === 'failed') {
      throw new Error(result.errorCode)
    }
    return commit()
  } catch (error) {
    if (resultPending) {
      // Timeout is not final: adopt late success; retain the old page on late failure.
      void resultPending
        .then(
          (result) => {
            if (result.status !== 'completed') {
              input.placements.cancelClientPageReservation(reservation)
              return
            }
            try {
              const placement = commit()
              input.onLateCommit?.(placement)
            } catch {
              retireSwitchedPage()
            }
          },
          () => {
            input.placements.cancelClientPageReservation(reservation)
            retirePlacement()
            releaseGrant()
          }
        )
        .finally(forgetPending)
    } else if (completed) {
      retireSwitchedPage()
    } else {
      input.placements.cancelClientPageReservation(reservation)
    }
    throw error
  } finally {
    if (!resultPending) {
      forgetPending()
    }
  }
}
