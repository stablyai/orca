import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { createTerminalPtyOwnershipIndex } from '@/store/terminals/retirement/terminal-pty-ownership-index'
import type { AiVaultDeleteSessionResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultOriginalPaneTarget, OriginalPaneState } from './ai-vault-original-pane'
import { findAllOriginalAiVaultSessionPanes } from './ai-vault-original-pane-tabs'
import {
  closeUnmountedTerminalSplitPane,
  collectTerminalTabLeafIds
} from './ai-vault-unmounted-split-close'

type OpenTabLookupState = OriginalPaneState & Pick<AppState, 'unifiedTabsByWorktree'>

export type AiVaultSessionOpenTabs = {
  agentSessionTabIds: string[]
  terminalTabIds: string[]
  terminalPanes: AiVaultOriginalPaneTarget[]
}

/** Every open tab or split pane that shows this session: its structured chat, sole-pane tabs, or specific split leaves. */
export function findAiVaultSessionOpenTabs(
  state: OpenTabLookupState,
  session: AiVaultSession
): AiVaultSessionOpenTabs {
  const agentSessionTabIds = new Set<string>()
  const structured = session.structuredSession
  if (structured) {
    for (const tab of state.unifiedTabsByWorktree[structured.workspaceId] ?? []) {
      if (tab.contentType === 'agent-session' && tab.entityId === structured.sessionId) {
        agentSessionTabIds.add(tab.id)
      }
    }
  }
  // A viewed person's tabs are theirs: deleting a session never closes them.
  for (const tabs of ownWorkspaceValues(state.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      if (
        tab.contentType === 'agent-session' &&
        tab.entityId === session.sessionId &&
        (!tab.executionHostId || tab.executionHostId === session.executionHostId)
      ) {
        agentSessionTabIds.add(tab.id)
      }
    }
  }
  // Only a pane that reported this provider session is closed; a prompt match is a guess.
  const matchedPanes = findAllOriginalAiVaultSessionPanes(state, session)
  const panesByTabId = new Map<string, AiVaultOriginalPaneTarget[]>()
  for (const pane of matchedPanes) {
    const existing = panesByTabId.get(pane.tabId)
    if (existing) {
      existing.push(pane)
    } else {
      panesByTabId.set(pane.tabId, [pane])
    }
  }
  const terminalTabIds: string[] = []
  const terminalPanes: AiVaultOriginalPaneTarget[] = []
  for (const [tabId, panes] of panesByTabId) {
    const tabLeafIds = collectTerminalTabLeafIds(state.terminalLayoutsByTabId[tabId])
    const matchedLeafIds = new Set(panes.map((pane) => pane.leafId))
    const hasUnrelatedPane = [...tabLeafIds].some((leafId) => !matchedLeafIds.has(leafId))
    if (hasUnrelatedPane) {
      terminalPanes.push(...panes)
    } else {
      terminalTabIds.push(tabId)
    }
  }
  return {
    agentSessionTabIds: [...agentSessionTabIds],
    terminalTabIds,
    terminalPanes
  }
}

/** Close every open tab or split pane holding this session (locally and on remote hosts). Returns count closed. */
export function closeAiVaultSessionTabs(session: AiVaultSession): number {
  const state = useAppStore.getState()
  const { agentSessionTabIds, terminalTabIds, terminalPanes } = findAiVaultSessionOpenTabs(
    state,
    session
  )
  for (const tabId of agentSessionTabIds) {
    state.closeUnifiedTab(tabId)
  }
  // Route sole-pane terminal tabs through closeTerminalTab so remote-host PTYs close on their owning host too.
  for (const tabId of terminalTabIds) {
    closeTerminalTab(tabId, {
      reason: 'user',
      force: true,
      skipRunningProcessConfirm: true
    })
  }
  let closedPanes = 0
  const unmountedPanes: AiVaultOriginalPaneTarget[] = []
  for (const pane of terminalPanes) {
    if (closeMountedTerminalLeaf(pane.tabId, pane.leafId)) {
      closedPanes += 1
    } else {
      unmountedPanes.push(pane)
    }
  }
  if (unmountedPanes.length > 0) {
    const ownershipIndex = createTerminalPtyOwnershipIndex(useAppStore.getState())
    for (const pane of unmountedPanes) {
      if (closeUnmountedTerminalSplitPane(pane, ownershipIndex)) {
        closedPanes += 1
      }
    }
  }
  return agentSessionTabIds.length + terminalTabIds.length + closedPanes
}

const IN_USE_RETRY_DELAY_MS = 500
const IN_USE_RETRY_ATTEMPTS = 10

function defaultWaitForRelease(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, IN_USE_RETRY_DELAY_MS))
}

/** Attempt delete first so failed/unsupported deletes keep live surfaces intact; close matching surfaces on session-in-use or after success. */
export async function executeAiVaultSessionDeleteWithTabClose(args: {
  session: AiVaultSession
  requestDelete: () => Promise<AiVaultDeleteSessionResult>
  closeTabs?: (session: AiVaultSession) => number
  waitForRelease?: () => Promise<void>
  maxRetries?: number
}): Promise<AiVaultDeleteSessionResult> {
  const closeTabs = args.closeTabs ?? closeAiVaultSessionTabs
  const waitForRelease = args.waitForRelease ?? defaultWaitForRelease
  const maxRetries = args.maxRetries ?? IN_USE_RETRY_ATTEMPTS

  let result = await args.requestDelete()
  let closedAny = false
  for (
    let attempt = 0;
    attempt < maxRetries && result.outcome === 'rejected' && result.reason === 'session-in-use';
    attempt++
  ) {
    if (closeTabs(args.session) > 0) {
      closedAny = true
    } else if (!closedAny) {
      // No open Orca surface owns this session, so retrying cannot release an external lock.
      break
    }
    await waitForRelease()
    result = await args.requestDelete()
  }
  if (result.outcome === 'deleted') {
    closeTabs(args.session)
  }
  return result
}
