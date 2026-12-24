// A host's pane keys in this client's terms; kept free of the store so the web client's ui.get can use it.
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../shared/workspace-layout/terminal-surface-id'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { AGENT_ACTIVITY_MARKS_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/activity-marks-runtime-capabilities'

/** A host's pane key as this client names it: a host terminal is mirrored here under a web-terminal tab. */
export function toClientPaneKey(hostPaneKey: string): string {
  if (chatPaneKeySessionId(hostPaneKey) !== null) {
    return hostPaneKey
  }
  const pane = parsePaneKey(hostPaneKey)
  if (!pane || isWebTerminalSurfaceTabId(pane.tabId)) {
    return hostPaneKey
  }
  return makePaneKey(toWebTerminalSurfaceTabId(pane.tabId), pane.leafId)
}

/**
 * A web client's host UI with its reads in this client's keys. A host with its own mark store keeps them under
 * its pane keys, while this client's store and its host sync hold mirrors; an older host takes them back whole
 * through ui.set, so they stay in its keys.
 */
export function withClientReadMarkKeys<
  T extends { acknowledgedAgentsByPaneKey?: Record<string, number> }
>(ui: T, environmentId: string | undefined): T {
  const reads = ui.acknowledgedAgentsByPaneKey
  if (
    !reads ||
    environmentId === undefined ||
    // Unknown counts as older: its keys must survive a whole-record ui.set back to it.
    readCachedRuntimeEnvironmentCapability(
      environmentId,
      AGENT_ACTIVITY_MARKS_RUNTIME_CAPABILITY
    ) !== true
  ) {
    return ui
  }
  const translated: Record<string, number> = {}
  for (const [hostKey, at] of Object.entries(reads)) {
    const key = toClientPaneKey(hostKey)
    // A legacy mirror key and its host key name one pane: the later read stands.
    translated[key] = Math.max(translated[key] ?? 0, at)
  }
  return { ...ui, acknowledgedAgentsByPaneKey: translated }
}
