import type {
  BrowserClientHostPlacementPreference,
  BrowserPageCreationPlacement
} from '#shared/browser/client-hosting/browser-client-host-placement'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { prepareBrowserClientHostPlacement } from '../../../browser/client-hosts/lifecycle/browser-client-host-placement-preparation'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import {
  isWslHostRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { getRuntimeEnvironmentStatus } from '../status/runtime-environment-status-probe'
export type PlacementHost = Pick<
  Parameters<typeof prepareBrowserClientHostPlacement>[0],
  'startHost' | 'closeHost'
>

// Keeps the first check (15 s) plus this one inside a page link's 60 s create budget.
const OPENING_TAB_RECHECK_TIMEOUT_MS = 5_000

const RELAYED_WSL_HOST_PLACEMENT = Object.freeze({ kind: 'server' as const })

export async function prepareNextTabPlacement(
  userDataPath: string,
  selector: string,
  enabled: boolean,
  loadHost: () => Promise<PlacementHost>
): Promise<BrowserPageCreationPlacement> {
  try {
    return await prepareRuntimeEnvironmentBrowserPlacement(
      userDataPath,
      { selector, preference: 'auto', enabled, requireStatus: true },
      loadHost
    )
  } catch (error) {
    if (!enabled && lastKnownServerCanStream(selector)) {
      return { kind: 'server' }
    }
    throw error
  }
}

export async function prepareRuntimeEnvironmentBrowserPlacement(
  userDataPath: string,
  args: {
    selector: string
    expectedPairingRevision?: number
    preference: BrowserClientHostPlacementPreference
    enabled: boolean
    requireStatus?: boolean
    openingTab?: boolean
  },
  loadHost: () => Promise<PlacementHost>
): Promise<BrowserPageCreationPlacement> {
  // A paired machine's WSL host isn't in this client's store, and this desktop can't lease its pages:
  // the machine itself hosts them when the create reaches it through its relay.
  if (parseRelayedWslHostEnvironmentId(args.selector)) {
    return RELAYED_WSL_HOST_PLACEMENT
  }
  const initialEnvironment = await resolveEnvironment(userDataPath, args.selector)
  requireConnected(initialEnvironment.id)
  // A paired host's pages are this desktop's guests, so the hub owns their sessions.
  const { startHost, closeHost } = await loadHost()
  const placement = await prepareBrowserClientHostPlacement({
    selector: initialEnvironment.id,
    expectedPairingRevision: args.expectedPairingRevision,
    preference: args.preference,
    enabled: args.enabled,
    resolveEnvironment: async (selector) => await resolveEnvironment(userDataPath, selector),
    getStatus: async (environmentId) => {
      requireConnected(environmentId)
      let status = await getRuntimeEnvironmentStatus(userDataPath, environmentId, undefined, {
        observeOnly: true
      })
      if (!status.ok && args.openingTab) {
        // The failure may be one reset connection, or an older verdict reused during backoff.
        status = await getRuntimeEnvironmentStatus(
          userDataPath,
          environmentId,
          OPENING_TAB_RECHECK_TIMEOUT_MS,
          { observeOnly: true, force: true }
        )
      }
      requireConnected(environmentId)
      if (
        !status.ok &&
        (args.requireStatus || (args.openingTab && !mayHaveServerBrowser(initialEnvironment)))
      ) {
        throw new RemoteRuntimeClientError(status.error.code, status.error.message)
      }
      return status
    },
    startHost,
    closeHost
  })
  if (placement.kind === 'client') {
    try {
      requireConnected(initialEnvironment.id)
    } catch (error) {
      const reason = error instanceof Error ? error : new Error(String(error))
      await closeHost(initialEnvironment.id, reason).catch(() => false)
      throw reason
    }
  }
  return placement
}

/** By the host's last answer; before any, only a WSL host is known to have no browser. */
function mayHaveServerBrowser(environment: KnownRuntimeEnvironment): boolean {
  return lastKnownServerCanStream(environment.id) ?? !isWslHostRuntimeEnvironment(environment)
}

/** Undefined for a host with no answer kept (a manual disconnect drops it); one that can't stream leaves its tabs to this desktop. */
export function lastKnownServerCanStream(environmentId: string): boolean | undefined {
  return getRuntimeEnvironmentStatusSnapshot(environmentId)?.status?.capabilities?.includes(
    BROWSER_SCREENCAST_RUNTIME_CAPABILITY
  )
}

function requireConnected(environmentId: string): void {
  if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    throw new Error('runtime_manually_disconnected')
  }
}
