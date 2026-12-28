import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type { OtherWindowTabOverview } from '#shared/window-ownership/window-ownership-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { NotesSendAgentTarget } from './notes-send-agent-targets'

function isLiveAgentStatusPayload(entry: AgentStatusIpcPayload): boolean {
  return !entry.agentEnded && !entry.providerSessionOnly && !entry.programStatusOnly
}

/**
 * Derive send targets for running agents owned by other windows of a split workspace (#88854).
 * Structured chat tabs come directly from the tab overview (and read permission state from the
 * live status snapshot); terminal tabs require a live agent status row so plain shells are skipped.
 */
export function deriveOtherWindowNotesSendTargets(args: {
  worktreeId: string
  otherWindowTabs: readonly OtherWindowTabOverview[]
  statusSnapshot: readonly AgentStatusIpcPayload[]
  localPaneKeys: ReadonlySet<string>
  localTabIds: ReadonlySet<string>
}): NotesSendAgentTarget[] {
  const { worktreeId, otherWindowTabs, statusSnapshot, localPaneKeys, localTabIds } = args
  const matchingTabs = otherWindowTabs.filter((tab) => tab.workspaceKey === worktreeId)
  if (matchingTabs.length === 0) {
    return []
  }

  const statusByPaneKey = new Map<string, AgentStatusIpcPayload>()
  const terminalStatusesByTabId = new Map<string, AgentStatusIpcPayload[]>()
  for (const entry of statusSnapshot) {
    if (!isLiveAgentStatusPayload(entry)) {
      continue
    }
    statusByPaneKey.set(entry.paneKey, entry)
    const parsed = parsePaneKey(entry.paneKey)
    if (parsed) {
      const list = terminalStatusesByTabId.get(parsed.tabId) ?? []
      list.push(entry)
      terminalStatusesByTabId.set(parsed.tabId, list)
    }
  }

  const seenPaneKeys = new Set<string>(localPaneKeys)
  const targets: NotesSendAgentTarget[] = []

  for (const tab of matchingTabs) {
    if (localTabIds.has(tab.tabId)) {
      continue
    }
    if (tab.contentType === 'agent-session') {
      if (!tab.agentSessionAgent) {
        continue
      }
      const paneKey = chatPaneKey(tab.entityId)
      if (seenPaneKeys.has(paneKey)) {
        continue
      }
      seenPaneKeys.add(paneKey)
      const status = statusByPaneKey.get(paneKey)
      const disabledReason =
        status?.state === 'blocked' || status?.state === 'waiting'
          ? 'Agent needs permission'
          : undefined
      targets.push({
        paneKey,
        tabId: tab.tabId,
        messageTarget: {
          kind: 'structured-session',
          sessionId: tab.entityId,
          otherWindow: { hostId: tab.hostId, agentSessionAgent: tab.agentSessionAgent }
        },
        agentType: tab.agentSessionAgent,
        tabTitle: tab.title,
        status: disabledReason ? 'disabled' : 'eligible',
        ...(disabledReason ? { disabledReason } : {}),
        otherWindow: { hostId: tab.hostId }
      })
      continue
    }

    if (tab.contentType === 'terminal') {
      const terminalStatuses = terminalStatusesByTabId.get(tab.tabId)
      if (!terminalStatuses?.length) {
        continue
      }
      for (const entry of terminalStatuses) {
        if (seenPaneKeys.has(entry.paneKey)) {
          continue
        }
        const parsed = parsePaneKey(entry.paneKey)
        if (!parsed) {
          continue
        }
        seenPaneKeys.add(entry.paneKey)
        const disabledReason =
          entry.state === 'blocked' || entry.state === 'waiting'
            ? 'Agent needs permission'
            : undefined
        targets.push({
          paneKey: entry.paneKey,
          tabId: parsed.tabId,
          messageTarget: { kind: 'terminal', tabId: parsed.tabId, leafId: parsed.leafId },
          agentType: entry.agentType,
          tabTitle: tab.title,
          status: disabledReason ? 'disabled' : 'eligible',
          ...(disabledReason ? { disabledReason } : {}),
          otherWindow: { hostId: tab.hostId }
        })
      }
    }
  }

  return targets
}
