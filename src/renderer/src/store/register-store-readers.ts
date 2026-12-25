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
// upward-import-ok: hands the store to the chat's sender, which store slices load
import { returnStructuredAgentSessionSendIfLost } from '@/components/native-chat/session/structured/delivery/structured-agent-session-lost-send-return'
// upward-import-ok: hands the store to the chat's sender, which store slices load
import { registerStructuredAgentSessionLostSendReturn } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-dispatch'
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
  registerWorkspaceHttpLinkBrowserOpener(openWorkspaceHttpLink)
  registerStructuredAgentSessionLostSendReturn(returnStructuredAgentSessionSendIfLost)
}
