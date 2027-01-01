import { BRIDGE_THREAD_PUT_ASIDE_GRANT } from '../page-lifecycle/bridge-thread-put-aside'
import {
  BRIDGE_WINDOW_OPEN_VERB,
  BRIDGE_WINDOW_SPLIT_GRANT
} from '../native-capabilities/bridge-window-verb'
import * as z from 'zod'
import { BRIDGE_APP_PAGE_GRANT, BRIDGE_APP_VERB } from '../app-page/bridge-app-page-names'
import { BRIDGE_ALERT_VERB } from '../native-capabilities/bridge-alert-verb'
import { BRIDGE_WORKSPACE_PEER_ROUTES_GRANT } from '../page-lifecycle/workspace-peer-route-support'
import {
  BRIDGE_LEGACY_EXTERNAL_LINK_CHARS,
  BRIDGE_MAX_EXTERNAL_LINK_CHARS,
  BRIDGE_MAX_METHOD_CHARS
} from './bridge-caps'

// Version gates incompatible shape; negotiate capabilities through grants. Drop unknown keys so independently updated desktop bundles and installed shells tolerate additive fields.
// New closed-list values are incompatible: older readers reject the whole frame. Negotiate them like opcodes rather than assuming unknown-key tolerance applies.
export const BRIDGE_PROTOCOL_VERSION = 1

export const BRIDGE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/

export const versionSchema = z.literal(BRIDGE_PROTOCOL_VERSION)
export const idSchema = z.string().regex(BRIDGE_ID_PATTERN)
// Constrain length only; method existence belongs to the desktop allowlist, whose valid names must not be rejected by a guessed charset.
export const methodSchema = z.string().min(1).max(BRIDGE_MAX_METHOD_CHARS)

export const BRIDGE_FOREGROUND_NUDGE_REASONS = ['focus', 'app-resume', 'network-change'] as const

// Negotiate fault before posting it; older shells reject unknown notify names as whole frames.
export const BRIDGE_FAULT_GRANT = 'fault'

// This shell only logs a fault marked `contained`; an older one would reload a page that still runs.
export const BRIDGE_CONTAINED_FAULT_GRANT = 'containedFault'

// The page owns one replaced history entry, so Back must pop native history. Reuse navigate rather than adding a grant absent from released routes.
export const BRIDGE_NAVIGATE_BACK_NOTIFY = 'navigate-back'

// External-link opening is separate from in-app navigation; shells may implement one without the other, so policy needs distinct grants.
export const BRIDGE_EXTERNAL_LINK_GRANT = 'externalLink'

// Negotiate rpcEnvelope before relying on extra wire fields; older shells drop unknown fields and could execute without caller-required metadata.
export const BRIDGE_RPC_ENVELOPE_GRANT = 'rpcEnvelope'

// This shell takes external links up to BRIDGE_MAX_EXTERNAL_LINK_CHARS; older shells refuse any past the route href cap.
export const BRIDGE_LONG_EXTERNAL_LINK_GRANT = 'externalLinkLong'

/** The longest external link this page's shell takes. */
export function bridgeExternalLinkMaxChars(hasGrant: (grant: string) => boolean): number {
  return hasGrant(BRIDGE_LONG_EXTERNAL_LINK_GRANT)
    ? BRIDGE_MAX_EXTERNAL_LINK_CHARS
    : BRIDGE_LEGACY_EXTERNAL_LINK_CHARS
}

// The shell skipped the build's language-catalog chunks, so the page reads its catalog from the desktop.
export const BRIDGE_HOST_CATALOGS_GRANT = 'hostCatalogs'

// This shell answers a session hand-off carrying a paneKey by returning to the session's existing entry; older shells push a second one.
export const BRIDGE_SESSION_PANE_RETURN_GRANT = 'sessionPaneReturn'

// This shell serves the chat visual frame, so visuals run their scripts in it; older shells keep them sealed.
export const BRIDGE_CHAT_VISUAL_FRAME_GRANT = 'chatVisualFrame'

// This shell forwards executionHost on /h/[hostId]/group/[groupId]; older shells drop it and would open the paired computer.
export const BRIDGE_RELAYED_GROUP_ROUTE_GRANT = 'relayedGroupRoute'

// This shell forwards orca://<source>/link return links into the focused page; older shells never do.
export const BRIDGE_CONNECTOR_RETURN_GRANT = 'connectorReturn'

// This shell accepts chat composer dismiss-zone bounds for native interactive keyboard dismissal.
export const BRIDGE_CHAT_DISMISS_ZONE_GRANT = 'chatDismissZone'

// This shell's app has its own launcher; a page asks for it by its Create Workspace route.
export const BRIDGE_NATIVE_LAUNCHER_GRANT = 'nativeLauncher'

// This shell goes Home when a page asks for Back with nothing beneath it; older shells ignore that Back.
export const BRIDGE_BACK_OR_HOME_GRANT = 'backOrHome'

/** This shell opens Home on the tab a page's `/?tab=` names; an older one would push a second Home. */
export const BRIDGE_HOME_TAB_GRANT = 'homeTab'

// This shell's app shows a shared artifact on a screen of its own; an older one sends the page to the browser.
export const BRIDGE_ARTIFACT_SCREEN_GRANT = 'artifactScreen'

// Granted to every page this shell opens, whatever its route declares.
export const BRIDGE_SHELL_GRANTS: readonly string[] = [
  BRIDGE_FAULT_GRANT,
  BRIDGE_CONTAINED_FAULT_GRANT,
  BRIDGE_RPC_ENVELOPE_GRANT,
  BRIDGE_HOST_CATALOGS_GRANT,
  BRIDGE_SESSION_PANE_RETURN_GRANT,
  BRIDGE_CHAT_VISUAL_FRAME_GRANT,
  BRIDGE_LONG_EXTERNAL_LINK_GRANT,
  BRIDGE_RELAYED_GROUP_ROUTE_GRANT,
  BRIDGE_CONNECTOR_RETURN_GRANT,
  BRIDGE_WORKSPACE_PEER_ROUTES_GRANT,
  BRIDGE_ALERT_VERB,
  BRIDGE_NATIVE_LAUNCHER_GRANT,
  BRIDGE_BACK_OR_HOME_GRANT,
  BRIDGE_HOME_TAB_GRANT,
  BRIDGE_ARTIFACT_SCREEN_GRANT,
  BRIDGE_THREAD_PUT_ASIDE_GRANT
]

// The dismiss zone is granted only by a shell that consumes it (iOS); the app's own verb only to an app page.
export const bridgeShellGrants = (host: {
  readonly onChatDismissZone?: unknown
  readonly readAppFacts?: unknown
  readonly windowOpen?: unknown
  readonly windowSplit?: unknown
}): readonly string[] => [
  ...BRIDGE_SHELL_GRANTS,
  ...(host.onChatDismissZone ? [BRIDGE_CHAT_DISMISS_ZONE_GRANT] : []),
  ...(host.readAppFacts ? [BRIDGE_APP_PAGE_GRANT, BRIDGE_APP_VERB] : []),
  ...(host.windowOpen ? [BRIDGE_WINDOW_OPEN_VERB] : []),
  ...(host.windowSplit ? [BRIDGE_WINDOW_SPLIT_GRANT] : [])
]
