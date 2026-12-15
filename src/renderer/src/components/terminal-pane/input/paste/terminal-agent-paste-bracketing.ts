import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { PaneForegroundAgentEntry } from '../../../../store/slices/agent-status/pane-authority/pane-foreground-agent'
import type { TerminalPasteTextOptions } from './terminal-paste-model'

/** Replay/remote paths can lose DECSET 2004; unbracketed CR submits an agent’s parked draft. */
export function isRemoteTerminalPasteBinding({
  clientPlatform,
  hostPlatform,
  connectionId,
  ptyId
}: {
  clientPlatform: NodeJS.Platform
  hostPlatform: NodeJS.Platform
  connectionId?: string | null
  ptyId?: string | null
}): boolean {
  if (connectionId) {
    return true
  }
  if (ptyId && isRemoteRuntimePtyId(ptyId)) {
    return true
  }
  return clientPlatform !== hostPlatform
}

function shouldForceMultilineBracketedPaste({
  isWindowsClient,
  isRemoteTerminalBinding,
  agent
}: {
  isWindowsClient: boolean
  isRemoteTerminalBinding: boolean
  agent: keyof typeof TUI_AGENT_CONFIG | null
}): boolean {
  return isWindowsClient || isRemoteTerminalBinding || agent !== null
}

/** Replay/ConPTY can lose DECSET 2004; unbracketed CR submits an agent’s parked draft. Shell silence cannot distinguish deliberate opt-out from bare cat, so require live agent identity. Verified Windows input-record agents need modified Enter instead. This chooses paste encoding, unlike the stricter keystroke-routing resolvers; downstream sanitizes ESC bytes. */
export function resolveProtectedMultilinePasteOptionsForPane({
  isWindowsClient,
  clientPlatform,
  hostPlatform,
  connectionId,
  ptyId,
  agentStatusByPaneKey,
  paneForegroundAgentByPaneKey,
  tabId,
  leafId
}: {
  isWindowsClient: boolean
  clientPlatform: NodeJS.Platform
  hostPlatform: NodeJS.Platform
  connectionId?: string | null
  ptyId?: string | null
  agentStatusByPaneKey: AcceptedAgentStatuses
  paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry>
  tabId: string
  leafId: string
}): TerminalPasteTextOptions | undefined {
  const isRemoteTerminalBinding = isRemoteTerminalPasteBinding({
    clientPlatform,
    hostPlatform,
    connectionId,
    ptyId
  })
  let paneKey: string
  try {
    paneKey = makePaneKey(tabId, leafId)
  } catch {
    // Malformed legacy pane keys must fall back; throwing here escapes the paste handler’s later catch.
    return shouldForceMultilineBracketedPaste({
      isWindowsClient,
      isRemoteTerminalBinding,
      agent: null
    })
      ? { forceBracketedPasteForMultiline: true }
      : undefined
  }
  return resolveProtectedMultilinePasteOptionsForAgentEvidence({
    isWindowsClient,
    isRemoteTerminalBinding,
    hostPlatform,
    foregroundAgent: paneForegroundAgentByPaneKey[paneKey]?.agent,
    entry: agentStatusByPaneKey.get(paneKey)
  })
}

export function resolveProtectedMultilinePasteOptionsForAgentEvidence({
  isWindowsClient,
  isRemoteTerminalBinding,
  hostPlatform,
  foregroundAgent,
  entry
}: {
  isWindowsClient: boolean
  isRemoteTerminalBinding?: boolean
  hostPlatform: NodeJS.Platform
  foregroundAgent: unknown
  entry: AgentStatusEntry | undefined
}): TerminalPasteTextOptions | undefined {
  // Rehydrated rows describe a previous process, not this pane’s current foreground.
  const agent = isTuiAgent(foregroundAgent)
    ? foregroundAgent
    : entry?.restoredUnconfirmed !== true && isTuiAgent(entry?.agentType)
      ? entry.agentType
      : null
  // No OSC 133 leaves shellForeground stale; done/TTL also excludes idle live agents. False negatives submit drafts, while false positives only change paste encoding.
  const windowsInputRecordPasteNewline = agent
    ? TUI_AGENT_CONFIG[agent].windowsInputRecordPasteNewline
    : undefined
  if (hostPlatform === 'win32' && windowsInputRecordPasteNewline) {
    return {
      windowsInputRecordNewline: windowsInputRecordPasteNewline
    }
  }
  return shouldForceMultilineBracketedPaste({
    isWindowsClient,
    isRemoteTerminalBinding: isRemoteTerminalBinding ?? false,
    agent
  })
    ? { forceBracketedPasteForMultiline: true }
    : undefined
}
