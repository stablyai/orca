import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import type { AiVaultDeleteSessionResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { findOriginalAiVaultSessionPane, type OriginalPaneState } from './ai-vault-original-pane'
import {
  findAllOriginalAiVaultSessionPaneTabIds,
  tabMatchesSessionHost
} from './ai-vault-original-pane-tabs'

type OpenTabLookupState = OriginalPaneState & Pick<AppState, 'unifiedTabsByWorktree'>

export type AiVaultSessionOpenTabs = {
  agentSessionTabIds: string[]
  terminalTabIds: string[]
}

/** Every open tab that shows this session: its structured chat, or the terminal pane that owns it. */
export function findAiVaultSessionOpenTabs(
  state: OpenTabLookupState,
  session: AiVaultSession
): AiVaultSessionOpenTabs {
  const agentSessionTabIds = new Set<string>()
  const terminalTabIds = new Set<string>()
  const structured = session.structuredSession
  if (structured) {
    for (const tab of state.unifiedTabsByWorktree[structured.workspaceId] ?? []) {
      if (tab.contentType === 'agent-session' && tab.entityId === structured.sessionId) {
        agentSessionTabIds.add(tab.id)
      }
    }
  }
  for (const tabs of Object.values(state.unifiedTabsByWorktree)) {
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
  const exactTabs = findAllOriginalAiVaultSessionPaneTabIds(state, session)
  for (const tabId of exactTabs) {
    terminalTabIds.add(tabId)
  }
  // Prompt matching is ambiguous; use it only when no pane proved the provider session.
  if (exactTabs.length === 0) {
    const originalPane = findOriginalAiVaultSessionPane(state, session)
    if (originalPane && tabMatchesSessionHost(state, originalPane, session)) {
      terminalTabIds.add(originalPane.tabId)
    }
  }
  return {
    agentSessionTabIds: [...agentSessionTabIds],
    terminalTabIds: [...terminalTabIds]
  }
}

/** Close every open tab holding this session (locally and on remote hosts). Returns count closed. */
export function closeAiVaultSessionTabs(session: AiVaultSession): number {
  const state = useAppStore.getState()
  const { agentSessionTabIds, terminalTabIds } = findAiVaultSessionOpenTabs(state, session)
  for (const tabId of agentSessionTabIds) {
    state.closeUnifiedTab(tabId)
  }
  // Route terminal tabs through closeTerminalTab so remote-host PTYs close on their owning host too.
  for (const tabId of terminalTabIds) {
    closeTerminalTab(tabId, {
      reason: 'user',
      force: true,
      skipRunningProcessConfirm: true
    })
  }
  return agentSessionTabIds.length + terminalTabIds.length
}

const IN_USE_RETRY_DELAY_MS = 500
const IN_USE_RETRY_ATTEMPTS = 10

function defaultWaitForRelease(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, IN_USE_RETRY_DELAY_MS))
}

/** Close open tabs before deleting, then retry briefly while a closing process releases its lock. */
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

  if (closeTabs(args.session) > 0) {
    await waitForRelease()
  }
  let result = await args.requestDelete()
  for (
    let attempt = 0;
    attempt < maxRetries && result.outcome === 'rejected' && result.reason === 'session-in-use';
    attempt++
  ) {
    closeTabs(args.session)
    await waitForRelease()
    result = await args.requestDelete()
  }
  return result
}
