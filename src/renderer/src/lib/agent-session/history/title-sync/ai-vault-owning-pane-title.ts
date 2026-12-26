import { readLiveRuntimePaneTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import { findRegisteredTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { getDecorativeAgentTitleSignature } from '../../../../../../shared/agent-status/title/agent-decorative-title-signature'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { AppState } from '@/store/types'
import type { AiVaultTitleRequest } from './ai-vault-tab-title-requests'

/** Equal keys mean the titles differ only by spinner frame. */
export function titleKey(title: string): string {
  const folded = title.replace('[ . ] Action Required', '[ ! ] Action Required')
  return getDecorativeAgentTitleSignature(folded) ?? folded
}

/** The mounted pane running the request's session; null when none is. */
export function owningPaneId(
  tabId: string,
  worktreeId: string,
  request: AiVaultTitleRequest
): number | null {
  const leafId = parsePaneKey(request.paneKey)?.leafId
  return leafId
    ? (findRegisteredTerminalTab(tabId, worktreeId)
        ?.tab.getManager()
        ?.getNumericIdForLeaf(leafId) ?? null)
    : null
}

export function shownOwningPaneTitleKey(
  state: AppState,
  request: AiVaultTitleRequest
): string | null {
  const paneId = owningPaneId(request.tabId, request.worktreeId, request)
  return paneId === null
    ? null
    : titleKey(
        readLiveRuntimePaneTitle(state.runtimePaneTitlesByTabId, request.tabId, paneId) ?? ''
      )
}
