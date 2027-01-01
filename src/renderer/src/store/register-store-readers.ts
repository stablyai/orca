import { registerStructuredSelectionCatalogStore } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import { canOfferHttpLinkGroupAction } from '@/lib/browser/navigation/http-link-in-group-availability'
import { openWorkspaceHttpLink } from '@/lib/browser/workspace/open-workspace-http-link'
import {
  registerHttpLinkStoreAccessor,
  registerHttpLinkGroupActionAvailability,
  registerWorkspaceHttpLinkBrowserOpener
} from '@/lib/browser/navigation/http-link-routing'
import { registerAppHttpLinkStateAccessor } from '@/lib/browser/navigation/app-http-link-open'
import { registerServerPortForwardStateAccessor } from '@/lib/workspace-ports/server-port-forward-support'
import { attachEditorBufferIdentityEvents } from './slices/editor/buffers/editor-buffer-identity-events'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { registerRuntimeServerLabel } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { registerHostStatusSource } from '@/runtime/rpc/compatibility/too-old-servers'
import {
  runtimeHostStatusEntry,
  runtimeStatusSubscriptionsFor
} from './slices/runtime-status/views/runtime-status-subscriptions'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { StoreObserverHost } from './store-observer-installers'

/** Hands the store to modules that cannot import it without an initialization cycle. */
export function registerStoreReaders(store: StoreObserverHost): void {
  registerStructuredSelectionCatalogStore({
    read: store.getState,
    subscribe: store.subscribe
  })
  registerHttpLinkStoreAccessor(() => store.getState(), store.subscribe)
  registerHttpLinkGroupActionAvailability((request) =>
    canOfferHttpLinkGroupAction(store.getState(), request)
  )
  registerAppHttpLinkStateAccessor(() => store.getState())
  registerServerPortForwardStateAccessor(() => store.getState())
  attachEditorBufferIdentityEvents(() => store.getState())
  registerWindowsPathAccessEnvironments(() => store.getState().runtimeEnvironments)
  registerRuntimeServerLabel((environmentId) =>
    selectExecutionHostDisplayLabel(store.getState(), toRuntimeExecutionHostId(environmentId))
  )
  const hostStatuses = runtimeStatusSubscriptionsFor(store)
  registerHostStatusSource({
    read: (environmentId) => runtimeHostStatusEntry(hostStatuses.readStatuses(), environmentId),
    subscribeChanges: (listener) => void hostStatuses.subscribeStatusChanges(listener)
  })
  registerWorkspaceHttpLinkBrowserOpener(openWorkspaceHttpLink)
}
