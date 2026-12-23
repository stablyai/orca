import type {
  BrowserClientHostPlacementPreference,
  BrowserPageCreationPlacement
} from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { prepareBrowserClientHostPlacement } from '../../../browser/client-hosts/lifecycle/browser-client-host-placement-preparation'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { getRuntimeEnvironmentStatus } from '../status/runtime-environment-status-probe'
import { loadBrowserHub } from '../../../browser/hub/browser-hub-loader'
import { requireRuntimeEnvironmentBrowserAdmission } from '../connections/runtime-environment-browser-retirement'

const RELAYED_WSL_HOST_PLACEMENT = Object.freeze({ kind: 'server' as const })

export async function prepareRuntimeEnvironmentBrowserPlacement(
  userDataPath: string,
  args: {
    selector: string
    expectedPairingRevision?: number
    preference: BrowserClientHostPlacementPreference
    enabled: boolean
    requireStatus?: boolean
  }
): Promise<BrowserPageCreationPlacement> {
  // A paired machine's WSL host isn't in this client's store, and this desktop can't lease its pages:
  // the machine itself hosts them when the create reaches it through its relay.
  if (parseRelayedWslHostEnvironmentId(args.selector)) {
    return RELAYED_WSL_HOST_PLACEMENT
  }
  const initialEnvironment = await resolveEnvironment(userDataPath, args.selector)
  requireConnected(initialEnvironment.id)
  // A paired host's pages are this desktop's guests, so the hub owns their sessions.
  const [{ closePairedRuntimeBrowserClientHostEnvironment, startPairedRuntimeBrowserClientHost }] =
    await Promise.all([
      import('../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime'),
      loadBrowserHub()
    ])
  const placement = await prepareBrowserClientHostPlacement({
    selector: initialEnvironment.id,
    expectedPairingRevision: args.expectedPairingRevision,
    preference: args.preference,
    enabled: args.enabled,
    resolveEnvironment: async (selector) => await resolveEnvironment(userDataPath, selector),
    getStatus: async (environmentId) => {
      requireConnected(environmentId)
      const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId, undefined, {
        observeOnly: true
      })
      requireConnected(environmentId)
      if (args.requireStatus && !status.ok) {
        throw new Error(status.error.message)
      }
      return status
    },
    startHost: (input) => {
      requireRuntimeEnvironmentBrowserAdmission(input.environment.id)
      return startPairedRuntimeBrowserClientHost(input)
    },
    closeHost: closePairedRuntimeBrowserClientHostEnvironment
  })
  if (placement.kind === 'client') {
    try {
      requireConnected(initialEnvironment.id)
    } catch (error) {
      const reason = error instanceof Error ? error : new Error(String(error))
      await closePairedRuntimeBrowserClientHostEnvironment(initialEnvironment.id, reason).catch(
        () => false
      )
      throw reason
    }
  }
  return placement
}

function requireConnected(environmentId: string): void {
  if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    throw new Error('runtime_manually_disconnected')
  }
}
