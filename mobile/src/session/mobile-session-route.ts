import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import {
  HOST_SESSION_ROUTE,
  ITEM_ONLY_PARAM,
  STANDALONE_SESSION_PARAM,
  type HostStackRouteTarget
} from '../navigation/host-stack-navigation'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { nextPaneIntent, SESSION_PANE_INTENT_PARAM } from './session-pane-intent'

export type MobileSessionRouteParams = {
  hostId: string
  worktreeId: string
  paneKey?: string
  botItem?: string
  /** Added once to the bot's Home Chat draft, as its Ask in chat does. */
  homeDraft?: string
  /** `paneKey` is this bot's Home Chat as last listed: its page sends nothing until the host confirms it. */
  homeChat?: { botId: string; sessionId: string }
  name?: string
  /** The server a `runtime:` workspace runs on; absent for the desktop's own workspaces. */
  executionHost?: ExecutionHostId
  expectedPeerFingerprint?: string
  expectedBotRuntimeId?: string
  expectedBotSourceId?: string
  /** Opens in place of the host's list, so Back returns to the opener. */
  standalone?: boolean
  /** Opens only to show its bot item or access request; Back from it returns to the opener. */
  itemOnly?: boolean
}

/** The session screen's shell route pathname, which the page's screen at that route also names. */
export function mobileSessionPathname(hostId: string, worktreeId: string): string {
  return `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}`
}

// Leave identities raw because the navigator owns parameter encoding.
export function mobileSessionRouteTarget({
  hostId,
  worktreeId,
  name,
  paneKey,
  botItem,
  homeDraft,
  homeChat,
  executionHost,
  expectedPeerFingerprint,
  expectedBotRuntimeId,
  expectedBotSourceId,
  standalone,
  itemOnly
}: MobileSessionRouteParams): HostStackRouteTarget {
  const guard = expectedBotRuntimeId ? nextPaneIntent() : undefined
  return {
    name: HOST_SESSION_ROUTE,
    params: {
      hostId,
      worktreeId,
      // A later Home open ends a refused link even when it has no pane to switch to.
      [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: guard ?? '1',
      ...(name ? { name } : {}),
      ...(paneKey ? { paneKey } : {}),
      ...(guard || paneKey ? { [SESSION_PANE_INTENT_PARAM]: guard ?? nextPaneIntent() } : {}),
      ...(botItem ? { botItem } : {}),
      ...(homeDraft ? { homeDraft } : {}),
      ...(homeChat ? { homeChat: `${homeChat.botId}/${homeChat.sessionId}` } : {}),
      ...(executionHost ? { executionHost } : {}),
      ...(expectedPeerFingerprint ? { expectedPeerFingerprint } : {}),
      ...(expectedBotRuntimeId ? { expectedBotRuntimeId } : {}),
      ...(expectedBotSourceId ? { expectedBotSourceId } : {}),
      ...(standalone ? { [STANDALONE_SESSION_PARAM]: '1' } : {}),
      ...(itemOnly ? { [ITEM_ONLY_PARAM]: '1' } : {})
    }
  }
}
