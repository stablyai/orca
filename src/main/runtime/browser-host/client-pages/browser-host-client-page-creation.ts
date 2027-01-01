import {
  closeUncommittedClientPage,
  retireUncommittedClientPage
} from './browser-host-uncommitted-client-page'
import type { BrowserHostLegacyPageRecoveryClaim } from './browser-host-page-legacy-recovery'
import type { BrowserHostPageInitializations } from './browser-host-page-initialization'
import { createBrowserHostClientPageRequest } from './browser-host-client-page-request'
import type {
  BrowserClientPagePlacementReservation,
  BrowserHostPagePlacementRegistry
} from '../reconciliation/browser-host-page-placement'
import { BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../leases/browser-host-capability-selection'
import { browserHostClientProfileFor } from '../profiles/browser-host-client-profile-metadata'
import type { BrowserClientAutomationResult as BrowserClientHostCommandResult } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import {
  DEFAULT_CLIENT_PAGE_CREATION_TIMEOUT_MS,
  MAX_CLIENT_PAGE_CREATION_TIMEOUT_MS
} from '#shared/browser/client-hosting/browser-client-page-creation-timeouts'
import { assertBrowserHostPageCommandAdmission } from '../commands/browser-host-page-command-admission'
import type { BrowserHostLease, BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import type { RuntimeBrowserClientPlacement } from '#shared/browser/client-hosting/runtime-browser-placement'

export type BrowserClientPageExecutionHostGrant = {
  placement: RuntimeBrowserClientPlacement
  executionHostKey: string
  release: () => void
}

export type BrowserHostClientPageCreateOptions = {
  browserPageId: string
  browserHostClientId: string
  pairedDeviceId: string
  browserProfileId: string
  executionHostKey: string
  requiredCapabilities?: readonly string[]
  timeoutMs?: number
  workspaceId?: string
  signal?: AbortSignal
  legacyRecovery?: BrowserHostLegacyPageRecoveryClaim
  committed?(placement: RuntimeBrowserClientPlacement): void
}

type ClientPageCreationDependencies = {
  selectLease(
    browserHostClientId: string,
    requiredCapabilities: readonly string[],
    pairedDeviceId: string
  ): BrowserHostLease
  requireLeaseState(lease: BrowserHostLease): BrowserHostLeaseState
  pagePlacements: BrowserHostPagePlacementRegistry
  initializations: Pick<
    BrowserHostPageInitializations,
    'whenPrepared' | 'retireUnpublished' | 'assertCreationAdmission'
  >
  executionHostGrants: Map<string, BrowserClientPageExecutionHostGrant>
}

type ClientPageHost = {
  lease: BrowserHostLease
  state: BrowserHostLeaseState
  ledger: NonNullable<BrowserHostLeaseState['commandLedger']>
  /** The host opens a blank page first and navigates it on a second command. */
  modern: boolean
}

/** What a creation holds so far, so that a failure can give it back. */
type ClientPageCreation = {
  host?: ClientPageHost
  reservation?: BrowserClientPagePlacementReservation
  grant?: { release(): void }
  /** The host may have opened the page. */
  issued: boolean
  placement?: RuntimeBrowserClientPlacement
  committedGrant?: BrowserClientPageExecutionHostGrant
}

export async function createBrowserHostClientPage(
  options: BrowserHostClientPageCreateOptions,
  dependencies: ClientPageCreationDependencies
): Promise<RuntimeBrowserClientPlacement> {
  const request = createBrowserHostClientPageRequest(
    clientPageCreationTimeout(options.timeoutMs),
    options.signal
  )
  const creation: ClientPageCreation = { issued: false }
  try {
    request.current()
    const host = selectClientPageHost(options, dependencies)
    creation.host = host
    const { lease, state, ledger, modern } = host
    let result: Promise<BrowserClientHostCommandResult> | undefined
    const admit = (): void => {
      request.current()
      assertCreationAdmission(options, dependencies, host, request.cancel)
      result = issueClientPageCreation(options, dependencies, host, creation)
    }
    if (modern) {
      await dependencies.initializations.whenPrepared(
        state,
        options.browserProfileId,
        options.executionHostKey,
        request.signal,
        admit
      )
    } else {
      admit()
    }
    const created = await request.wait(result!)
    request.current()
    if (created.status === 'failed') {
      throw new Error(created.errorCode)
    }
    if (modern) {
      const initialized = await request.wait(
        ledger.issue({
          browserPageId: options.browserPageId,
          pageHostGeneration: creation.reservation!.placement.pageHostGeneration,
          command: { type: 'navigate', url: 'about:blank' },
          resultAdmission: 'reserved-page'
        }).result
      )
      if (initialized.status === 'failed') {
        throw new Error(initialized.errorCode)
      }
    }
    request.current()
    dependencies.requireLeaseState(lease)
    options.legacyRecovery?.validate(state)
    const placement = dependencies.pagePlacements.commitClientPageReservation(creation.reservation!)
    creation.placement = placement
    creation.committedGrant = {
      placement,
      executionHostKey: options.executionHostKey,
      release: creation.grant!.release
    }
    dependencies.executionHostGrants.set(options.browserPageId, creation.committedGrant)
    if (options.legacyRecovery) {
      options.legacyRecovery.commit(state, placement, () => options.committed?.(placement))
    } else {
      options.committed?.(placement)
    }
    return placement
  } catch (error) {
    undoClientPageCreation(options, dependencies, creation)
    throw error
  } finally {
    request.dispose()
    options.legacyRecovery?.finish()
  }
}

function selectClientPageHost(
  options: BrowserHostClientPageCreateOptions,
  dependencies: ClientPageCreationDependencies
): ClientPageHost {
  const lease = dependencies.selectLease(
    options.browserHostClientId,
    [BROWSER_HOST_WEBVIEW_CAPABILITY, ...(options.requiredCapabilities ?? [])],
    options.pairedDeviceId
  )
  if (lease.pairedDeviceId !== options.pairedDeviceId) {
    throw new Error('browser_host_lease_stale')
  }
  if (lease.pageCommandProtocolVersion !== 1 || lease.pageReconciliationProtocolVersion !== 1) {
    throw new Error('browser_host_reconciliation_protocol_required')
  }
  const state = dependencies.requireLeaseState(lease)
  const ledger = state.commandLedger
  if (!ledger) {
    throw new Error('browser_host_command_protocol_required')
  }
  const modern = lease.hostCapabilities.includes(BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY)
  return { lease, state, ledger, modern }
}

/** The host is still the selected one, and nothing else holds the page's id. */
function assertCreationAdmission(
  options: BrowserHostClientPageCreateOptions,
  dependencies: ClientPageCreationDependencies,
  { lease, state, ledger }: ClientPageHost,
  cancel: () => void
): void {
  if (
    dependencies.requireLeaseState(lease) !== state ||
    state.commandLedger !== ledger ||
    state.lease.pairedDeviceId !== options.pairedDeviceId
  ) {
    throw new Error('browser_host_lease_stale')
  }
  if (dependencies.executionHostGrants.has(options.browserPageId)) {
    throw new Error('browser_page_replacement_requires_retirement')
  }
  if (options.legacyRecovery) {
    options.legacyRecovery.admit(options.browserPageId, state, cancel)
  } else {
    dependencies.initializations.assertCreationAdmission(options.browserPageId)
  }
  dependencies.pagePlacements.assertPlacementAdmission(options.browserPageId)
}

function issueClientPageCreation(
  options: BrowserHostClientPageCreateOptions,
  dependencies: ClientPageCreationDependencies,
  { lease, state, ledger, modern }: ClientPageHost,
  creation: ClientPageCreation
): Promise<BrowserClientHostCommandResult> {
  const reservation = dependencies.pagePlacements.reserveNewClientPage(options.browserPageId, lease)
  creation.reservation = reservation
  creation.grant = state.executionHostGrants.retain(options.executionHostKey)
  const command = {
    type: 'createPage' as const,
    ...(modern ? { initialUrl: 'about:blank' } : {}),
    browserProfileId: options.browserProfileId,
    ...browserHostClientProfileFor(state.lease, options.browserProfileId),
    executionHostKey: options.executionHostKey,
    ...(options.workspaceId ? { workspaceId: options.workspaceId } : {})
  }
  assertBrowserHostPageCommandAdmission(state.lease, command, (key) =>
    state.executionHostGrants.require(key)
  )
  return ledger.issue(
    {
      browserPageId: options.browserPageId,
      pageHostGeneration: reservation.placement.pageHostGeneration,
      command,
      resultAdmission: 'reserved-page'
    },
    () => {
      creation.issued = true
    }
  ).result
}

function undoClientPageCreation(
  options: BrowserHostClientPageCreateOptions,
  dependencies: ClientPageCreationDependencies,
  creation: ClientPageCreation
): void {
  const { host, reservation, placement, committedGrant } = creation
  const { executionHostGrants, pagePlacements } = dependencies
  if (host && reservation) {
    if (committedGrant && executionHostGrants.get(options.browserPageId) === committedGrant) {
      executionHostGrants.delete(options.browserPageId)
    }
    // Exact cleanup takes the slot and grant before the request gives up its reservation.
    if (discardUncommittedPage(options, dependencies, creation, host, reservation.placement)) {
      creation.grant = undefined
    }
    if (placement && pagePlacements.getPlacement(options.browserPageId) === placement) {
      pagePlacements.completePageRetirement(
        pagePlacements.beginPageRetirement(options.browserPageId, placement)
      )
    }
    pagePlacements.cancelClientPageReservation(reservation)
  }
  creation.grant?.release()
}

/** True when a cleanup of the page took over its grant. */
function discardUncommittedPage(
  options: BrowserHostClientPageCreateOptions,
  dependencies: ClientPageCreationDependencies,
  { issued, grant }: ClientPageCreation,
  { state, modern }: ClientPageHost,
  reserved: RuntimeBrowserClientPlacement
): boolean {
  const { browserPageId, executionHostKey } = options
  if (!issued) {
    if (state.commandLedger) {
      retireUncommittedClientPage(state.commandLedger, browserPageId, reserved.pageHostGeneration)
    }
    return false
  }
  if (options.legacyRecovery) {
    return options.legacyRecovery.failed(reserved, executionHostKey, grant!.release)
  }
  if (!modern) {
    closeUncommittedClientPage(state, browserPageId, reserved)
    return false
  }
  dependencies.initializations.retireUnpublished(
    state,
    {
      browserPageId,
      browserProfileId: options.browserProfileId,
      workspaceId: options.workspaceId ?? '',
      expected: reserved,
      url: 'about:blank',
      isCurrent: () => false,
      resolveExecutionHostKey: async () => null,
      publish: () => {}
    },
    { executionHostKey, releaseGrant: grant!.release }
  )
  return true
}

export function clientPageCreationTimeout(timeoutMs: number | undefined): number {
  const resolved = timeoutMs ?? DEFAULT_CLIENT_PAGE_CREATION_TIMEOUT_MS
  if (
    !Number.isInteger(resolved) ||
    resolved < 1 ||
    resolved > MAX_CLIENT_PAGE_CREATION_TIMEOUT_MS
  ) {
    throw new Error('browser_host_page_creation_timeout_invalid')
  }
  return resolved
}

export async function waitForClientPageCreationResult(
  result: Promise<BrowserClientHostCommandResult>,
  timeoutMs: number
): Promise<BrowserClientHostCommandResult> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      result,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error('browser_host_page_creation_timeout')),
          timeoutMs
        )
      })
    ])
  } finally {
    if (timeout) {
      clearTimeout(timeout)
    }
  }
}
