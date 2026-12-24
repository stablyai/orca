import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode
} from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  canToggleNativeChat,
  type NativeChatAvailabilityInput
} from '../../../../../../shared/native-chat/native-chat-availability'
import type { TerminalPaneStoreActions } from '../../../terminal-pane/controller/use-terminal-pane-store-actions'

function layoutNodeContainsLeaf(node: TerminalPaneLayoutNode | null, leafId: string): boolean {
  if (!node) {
    return false
  }
  if (node.type === 'leaf') {
    return node.leafId === leafId
  }
  return layoutNodeContainsLeaf(node.first, leafId) || layoutNodeContainsLeaf(node.second, leafId)
}

export function resolveNativeChatActiveLayoutLeafId(
  layout: TerminalLayoutSnapshot | null | undefined
): string | null {
  if (!layout) {
    return null
  }
  if (layout.activeLeafId) {
    // Reject stale active ids after close/hydration so removed panes cannot inherit chat routing.
    return !layout.root || layoutNodeContainsLeaf(layout.root, layout.activeLeafId)
      ? layout.activeLeafId
      : null
  }
  return layout.root?.type === 'leaf' ? layout.root.leafId : null
}

export { isTerminalTabWideFallbackSafe as isNativeChatTabWideFallbackSafe } from '../../../../../../shared/agent-status/mobile-terminal-status-shaping'

/** Tab-wide evidence applies only to the original sole pane, never split siblings. */
export function nativeChatLeafOwnsTabWideEvidence(args: {
  ownerLeafId: string | null
  leafId: string | null
  leafIds: readonly string[]
}): boolean {
  const { ownerLeafId, leafId, leafIds } = args
  if (!ownerLeafId || !leafId) {
    return false
  }
  // A split makes original tab-wide evidence insufficient for any individual sibling.
  return leafIds.length === 1 && leafIds[0] === leafId && ownerLeafId === leafId
}

export function nativeChatLaunchAgentForLeaf(args: {
  launchAgent?: TuiAgent | null
  launchAgentLeafId: string | null
  leafId: string | null
  leafIds: readonly string[]
}): TuiAgent | null {
  const { launchAgent, launchAgentLeafId, leafId, leafIds } = args
  if (!launchAgent) {
    return null
  }
  return nativeChatLeafOwnsTabWideEvidence({
    ownerLeafId: launchAgentLeafId,
    leafId,
    leafIds
  })
    ? launchAgent
    : null
}

export function nativeChatLeafCanToggle(args: {
  leafId: string | null
  detectedAgent: NativeChatAvailabilityInput['detectedAgent']
  launchAgent: NativeChatAvailabilityInput['launchAgent']
  launchAgentLeafId: string | null
  leafIds: readonly string[]
  resolveTitleAgentForLeaf: (leafId: string | null) => NativeChatAvailabilityInput['resolvedAgent']
  nativeChatTranscriptIsLocalReadable: boolean
}): boolean {
  const launchAgent = nativeChatLaunchAgentForLeaf({
    launchAgent: args.launchAgent,
    launchAgentLeafId: args.launchAgentLeafId,
    leafId: args.leafId,
    leafIds: args.leafIds
  })
  return canToggleNativeChat({
    contentType: 'terminal',
    launchAgent: args.detectedAgent ? null : launchAgent,
    detectedAgent: args.detectedAgent,
    resolvedAgent: args.detectedAgent ? null : args.resolveTitleAgentForLeaf(args.leafId),
    nativeChatTranscriptIsLocalReadable: args.nativeChatTranscriptIsLocalReadable
  })
}

export type NativeChatLeafRoute = {
  chatLeafId: string | null
  exitChat: boolean
}

export function applyNativeChatLeafRouteEffects(args: {
  route: NativeChatLeafRoute
  chatLeafId: string | null
  /** This pane's own pick; `chatLeafId` can be the saved layout's while a moved pane mounts. */
  selectedChatLeafId: string | null
  isChatViewMode: boolean
  currentMode: boolean
  existingLayout: TerminalLayoutSnapshot | undefined
  tabId: string
  unifiedTabId: string | undefined
  setChatLeafId: (leafId: string | null) => void
  setTabLayout: TerminalPaneStoreActions['setTabLayout']
  setTabViewMode: TerminalPaneStoreActions['setTabViewMode']
  onChatExit: (chatLeafId: string | null) => void
}): void {
  const { route, chatLeafId, isChatViewMode, currentMode, existingLayout, tabId, unifiedTabId } =
    args
  if (!isChatViewMode && currentMode && chatLeafId && route.chatLeafId === null) {
    // Keep the owner through the batched toggle that turns chat mode on.
    return
  }
  if (route.chatLeafId !== args.selectedChatLeafId) {
    args.setChatLeafId(route.chatLeafId)
  }
  if (existingLayout && existingLayout.chatLeafId !== (route.chatLeafId ?? undefined)) {
    if (route.chatLeafId) {
      args.setTabLayout(tabId, { ...existingLayout, chatLeafId: route.chatLeafId })
    } else if (existingLayout.chatLeafId) {
      const nextLayout = { ...existingLayout }
      delete nextLayout.chatLeafId
      args.setTabLayout(tabId, nextLayout)
    }
  }
  if (route.exitChat && unifiedTabId) {
    args.onChatExit(chatLeafId)
    args.setTabViewMode(unifiedTabId, 'terminal')
  }
}

export function resolveNativeChatLeafRoute(args: {
  isChatViewMode: boolean
  chatLeafId: string | null
  activeLeafId: string | null
  chatLeafStillMounted: boolean
  activeLeafIsEligible: boolean
  chatLeafHasConfirmedAgentExit?: boolean
  /** Suppress exitChat when a recent Chat UI send may race a false title exit. */
  suppressExitChat?: boolean
}): NativeChatLeafRoute {
  const confirmedAgentExit = args.chatLeafHasConfirmedAgentExit
  if (!args.isChatViewMode) {
    return { chatLeafId: null, exitChat: false }
  }
  if (args.chatLeafId && args.chatLeafStillMounted && !confirmedAgentExit) {
    // Missing reconnect evidence is not an agent exit; retain chat while its owning pane remains mounted.
    return { chatLeafId: args.chatLeafId, exitChat: false }
  }
  // Why: run before eligible-sibling retarget so a false exit during the send
  // grace window cannot steal Chat onto a sibling pane (#10098 / CodeRabbit).
  if (
    args.suppressExitChat &&
    args.chatLeafId &&
    args.chatLeafStillMounted &&
    args.chatLeafHasConfirmedAgentExit
  ) {
    return { chatLeafId: args.chatLeafId, exitChat: false }
  }
  // Hydration may temporarily lack an active pane; preserve mode until a concrete owner exists.
  if (!args.activeLeafId && !confirmedAgentExit) {
    return { chatLeafId: args.chatLeafId, exitChat: false }
  }
  if (args.chatLeafId && !args.chatLeafStillMounted && !confirmedAgentExit) {
    // Closing the owner is explicit; do not transfer chat to the newly active sibling.
    return { chatLeafId: null, exitChat: true }
  }
  if (args.activeLeafIsEligible && (!confirmedAgentExit || args.activeLeafId !== args.chatLeafId)) {
    return { chatLeafId: args.activeLeafId, exitChat: false }
  }
  // Return to terminal after owner removal or confirmed agent exit so the composer cannot target a shell.
  return { chatLeafId: null, exitChat: true }
}
