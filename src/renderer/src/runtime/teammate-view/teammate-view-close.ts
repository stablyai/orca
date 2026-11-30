// Closing a tab in a viewed teammate's workspace closes it in their list on the host; this window's
// own close (and its PTY rules) never runs for it. Unsaved text in their files is asked about first,
// through the editor's own prompt, on a close and on leaving their workspace.
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { isBotChatTab } from '@/components/bots/bot-workspace'
import { requestEditorFileClose } from '@/components/editor/autosave/editor-autosave'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  getClientHostedBrowserRowSelection,
  isClientHostedBrowserRowSelectionLive
} from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import type { KeybindingContext } from '../../../../shared/keybindings/types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '@/store/types'
import { toHostSessionTabId } from '../../../../shared/workspace-layout/terminal-surface-id'
import {
  homeOfPersonWorkspace,
  parsePersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { toRuntimeWorktreeSelector } from '../rpc/targets/runtime-worktree-selector'
import { resolveHostSessionTabIdForWebSessionTab } from '../web-session-tabs-sync/identity/tracking-mappings'
import { teammateViewOwner } from './teammate-view-owner-name'
import { viewedPageTabId } from './teammate-view-page-tabs'

export function closeViewedTeammateTab(
  view: PersonWorkspaceKey,
  tab: Pick<Tab, 'id' | 'entityId' | 'contentType'>
): void {
  const close = (): void => {
    const state = useAppStore.getState()
    const hostTabId =
      resolveHostSessionTabIdForWebSessionTab(state, {
        environmentId: teammateViewOwner(view),
        worktreeId: view,
        tabId: tab.contentType === 'terminal' ? tab.entityId : tab.id
      }) ?? (tab.contentType === 'terminal' ? toHostSessionTabId(tab.entityId) : tab.id)
    closeInTheirList(view, hostTabId)
  }
  if (
    isEditorTabContentType(tab.contentType) &&
    needsSavePromptOnClose(useAppStore.getState(), tab.entityId)
  ) {
    // Their list loses the tab only once the prompt saved or discarded it; Cancel keeps both.
    requestEditorFileClose(tab.entityId, { tabId: tab.id, onClosed: close })
    return
  }
  close()
}

/** Runs `then` once each unsaved file of theirs was saved or discarded through the editor's
 *  prompt, one at a time; a Cancel anywhere keeps the view as it is. */
export function settleViewedTeammateEdits(view: PersonWorkspaceKey, then: () => void): void {
  const state = useAppStore.getState()
  const unsaved = state.openFiles.filter(
    (file) => file.worktreeId === view && needsSavePromptOnClose(state, file.id)
  )
  const next = (index: number): void => {
    const file = unsaved[index]
    if (file) {
      requestEditorFileClose(file.id, { onClosed: () => next(index + 1) })
    } else {
      then()
    }
  }
  next(0)
}

/** A page of theirs, drawn as a row placed on their computer. */
export function closeViewedTeammatePage(view: PersonWorkspaceKey, browserPageId: string): void {
  const tabId = viewedPageTabId(view, browserPageId)
  if (tabId) {
    closeInTheirList(view, tabId)
  }
}

/** Closes the visible target in a viewed teammate's workspace (a selected page row takes priority
 *  over the group's underlying tab). Returns false when terminal focus owns a pane-level close. */
export function closeViewedTeammateSurfaceTarget(
  state: Pick<
    AppState,
    'activeGroupIdByWorktree' | 'getActiveTab' | 'groupsByWorktree' | 'unifiedTabsByWorktree'
  >,
  view: PersonWorkspaceKey,
  context?: KeybindingContext
): boolean {
  const selection = getClientHostedBrowserRowSelection()
  const groups = state.groupsByWorktree[view] ?? []
  const activeGroupId = state.activeGroupIdByWorktree[view]
  if (
    selection?.worktreeId === view &&
    (!activeGroupId || selection.groupId === activeGroupId) &&
    isClientHostedBrowserRowSelectionLive(selection, groups)
  ) {
    closeViewedTeammatePage(view, selection.browserPageId)
    return true
  }
  const tab = state.getActiveTab(view)
  if (!tab) {
    return false
  }
  if (context === 'terminal' && tab.contentType === 'terminal') {
    return false
  }
  if (isBotChatTab(tab)) {
    return true
  }
  closeViewedTeammateTab(view, tab)
  return true
}

/** One pane of a split terminal of theirs: the wire names it `<tab>::<leaf>`. */
export function closeViewedTeammatePane(
  view: PersonWorkspaceKey,
  terminalTabId: string,
  leafId: string
): void {
  closeInTheirList(view, `${toHostSessionTabId(terminalTabId)}::${leafId}`)
}

function closeInTheirList(view: PersonWorkspaceKey, tabId: string): void {
  const ref = parsePersonWorkspaceKey(view)
  const home = homeOfPersonWorkspace(view)
  if (!ref || !home) {
    return
  }
  void window.api.runtime
    .call({
      method: 'session.tabs.close',
      params: {
        worktree: toRuntimeWorktreeSelector(home),
        tabId,
        person: { accountId: ref.accountId },
        reason: 'user'
      }
    })
    .then((response) => {
      if (!response.ok) {
        toast.error(response.error.message)
      }
    })
}
