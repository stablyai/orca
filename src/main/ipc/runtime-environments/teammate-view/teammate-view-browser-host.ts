// A page the owner opens while viewing a teammate's workspace runs on this computer, as a page a
// teammate's own device opens runs on theirs: its placement is prepared as for any paired host, and
// this computer's browser host attaches over the view itself, as one more of their devices.
import { randomUUID } from 'node:crypto'
import type {
  BrowserClientHostPlacementPreference,
  BrowserPageCreationPlacement
} from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  clearRemoteRuntimeOneLink,
  setRemoteRuntimeOneLink,
  type RemoteRuntimeOneLink
} from '../../../../shared/remote-runtime/control/remote-runtime-one-link'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { loadBrowserHub } from '../../../browser/hub/browser-hub-loader'
import { prepareBrowserClientHostPlacement } from '../../../browser/client-hosts/lifecycle/browser-client-host-placement-preparation'
import {
  closePairedRuntimeBrowserClientHostEnvironment,
  startPairedRuntimeBrowserClientHost
} from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime'
import {
  answerTeammateViewCall,
  answerTeammateViewStatus,
  onTeammateViewRetentionChange,
  openTeammateViewStream
} from './teammate-view-channel'

const VIEW_PAIRING_REVISION = 1

/** The view as a paired host's record names it: no socket, its one link is the view. */
function viewEnvironment(selector: string, name: string): KnownRuntimeEnvironment {
  return {
    id: selector,
    name,
    createdAt: VIEW_PAIRING_REVISION,
    updatedAt: VIEW_PAIRING_REVISION,
    pairingRevision: VIEW_PAIRING_REVISION,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      {
        id: 'view',
        kind: 'websocket',
        label: 'View',
        endpoint: `${selector}://`,
        deviceToken: selector,
        publicKeyB64: selector
      }
    ],
    preferredEndpointId: 'view'
  }
}

/** Calls and streams on the view, as a host's one link carries them for its paired clients. */
function viewLink(selector: string): RemoteRuntimeOneLink {
  return {
    socketGeneration: { peek: () => 0 },
    request: async (method, params) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers type the result of the method they named, as over a socket.
      (await answerTeammateViewCall({ selector, method, params }, true)) as never,
    subscribe: async (method, params, _timeoutMs, callbacks, signal, stream) => {
      const requestId = `teammate-view:${randomUUID()}`
      const opened = openTeammateViewStream(
        selector,
        true,
        { id: requestId, method, params, clientCapabilities: stream?.channelCapabilities },
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the subscriber types the result of the method it named, as over a socket.
          response: (response) => callbacks.onResponse(response as never),
          binary: (bytes) => callbacks.onBinary?.(bytes),
          ended: () => callbacks.onClose?.()
        }
      )
      if (!opened) {
        throw new RemoteRuntimeClientError('remote_runtime_unavailable', 'unknown_tab_list_person')
      }
      signal?.addEventListener('abort', opened.close, { once: true })
      return {
        requestId,
        close: opened.close,
        sendBinary: opened.sendBinary,
        sendRequest: (requestMethod, requestParams) =>
          opened.sendRequest(requestMethod, requestParams)
      }
    }
  }
}

const linkedViews = new Set<string>()

onTeammateViewRetentionChange((isActive) => {
  for (const selector of Array.from(linkedViews)) {
    if (!isActive(selector)) {
      unlinkTeammateView(selector)
    }
  }
})

/** The view as a paired host record, its connection carried by the view itself. */
export function linkTeammateView(selector: string, name: string): KnownRuntimeEnvironment {
  const environment = viewEnvironment(selector, name)
  setRemoteRuntimeOneLink(selector, getPreferredPairedRuntimeConnection(environment), () =>
    viewLink(selector)
  )
  linkedViews.add(selector)
  return environment
}

/** Releases a view's in-process one-link and browser client host when its share ends. */
export function unlinkTeammateView(selector: string): void {
  if (!linkedViews.delete(selector)) {
    return
  }
  clearRemoteRuntimeOneLink(selector)
  void closePairedRuntimeBrowserClientHostEnvironment(selector).catch(() => {})
}

/** Placement for a page on a view: client-hosted on this computer, as a teammate's device hosts its own. */
export async function prepareTeammateViewBrowserPlacement(
  args: {
    selector: string
    expectedPairingRevision?: number
    preference: BrowserClientHostPlacementPreference
    enabled: boolean
    requireStatus?: boolean
  },
  fromWindow: boolean
): Promise<BrowserPageCreationPlacement> {
  const status = await answerTeammateViewStatus(args.selector, fromWindow)
  if (!status.ok) {
    throw new RemoteRuntimeClientError(status.error.code, status.error.message)
  }
  const environment = linkTeammateView(args.selector, status.result.machineName ?? 'Quibo')
  return prepareBrowserClientHostPlacement({
    selector: environment.id,
    expectedPairingRevision: args.expectedPairingRevision,
    preference: args.preference,
    enabled: args.enabled,
    resolveEnvironment: () => environment,
    getStatus: async () => {
      const probe = await answerTeammateViewStatus(args.selector, fromWindow)
      if (args.requireStatus && !probe.ok) {
        throw new RemoteRuntimeClientError(probe.error.code, probe.error.message)
      }
      return probe
    },
    startHost: async (input) => {
      await loadBrowserHub()
      return startPairedRuntimeBrowserClientHost(input)
    },
    closeHost: closePairedRuntimeBrowserClientHostEnvironment
  })
}
