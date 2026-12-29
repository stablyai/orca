// Closes a mobile/paired editor session tab: tries the host window when it owns the workspace,
// falling back to main's layout or headless session retirement when the window has not mounted it.
import type {
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  SESSION_TAB_CLOSE_PINNED_ERROR,
  SESSION_TAB_NOT_FOUND_ERROR,
  type SessionTabCloseConsent
} from '#shared/workspace-layout/client-views/session-tab-close'
import { editorTabFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { holdsUnsavedText } from '../../../../shared/workspace-session/repeated-editor-files'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import {
  retireHeadlessMobileSessionEditorTab,
  type HeadlessEditorRetirementHost
} from '../../session-tabs/restoration/headless-editor-tabs'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'

export type MobileEditorSessionTab = RuntimeMobileSessionMarkdownTab | RuntimeMobileSessionFileTab

export type MobileEditorSessionCloseOps = {
  closeSessionTabInWindow?: (tabId: string, worktreeId: string) => void | Promise<void>
  ownsMainLayoutTab: (worktreeId: string, tabId: string) => boolean
  applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
}

export async function closeMobileEditorSessionTab(
  host: HeadlessEditorRetirementHost,
  ops: MobileEditorSessionCloseOps,
  worktreeId: string,
  tab: MobileEditorSessionTab,
  { force, pinConfirmed }: SessionTabCloseConsent
): Promise<void> {
  let windowError: Error | undefined
  if (windowOwns(worktreeId) && ops.closeSessionTabInWindow) {
    try {
      await ops.closeSessionTabInWindow(tab.id, worktreeId)
      return
    } catch (error) {
      if (!(
        error instanceof Error &&
        (error.message === SESSION_TAB_NOT_FOUND_ERROR || error.message === 'renderer_unavailable')
      )) {
        throw error
      }
      windowError = error
    }
  }
  const refusePinned = !(pinConfirmed ?? force)
  const mainClosed = await closeEditorRowInMainLayout(
    host,
    ops,
    worktreeId,
    tab,
    force,
    refusePinned
  )
  const closed =
    mainClosed ?? retireHeadlessMobileSessionEditorTab(host, worktreeId, tab, force, refusePinned)
  if (!closed) {
    throw windowError ?? new Error('runtime_unavailable')
  }
}

async function closeEditorRowInMainLayout(
  host: HeadlessEditorRetirementHost,
  ops: MobileEditorSessionCloseOps,
  worktreeId: string,
  tab: MobileEditorSessionTab,
  force: boolean | undefined,
  refusePinned: boolean
): Promise<true | null> {
  if (!ops.ownsMainLayoutTab(worktreeId, tab.id)) {
    return null
  }
  const isDirty =
    !force &&
    isDirtyEditorTab(host.sessions.getWorkspaceSessionForWorktree(worktreeId), worktreeId, tab)
  const reply = await ops.applyLayoutCommand({
    type: 'closeTabs',
    workspace: worktreeId,
    tabIds: [tab.id],
    refusePinned,
    ...(force ? { force: true } : isDirty ? { dirtyTabIds: [tab.id] } : {})
  })
  if (!reply.ok && reply.code === 'workspace_not_found') {
    return null
  }
  const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
  if (refusal) {
    throw new Error(refusal === 'tab_pinned' ? SESSION_TAB_CLOSE_PINNED_ERROR : refusal)
  }
  return true
}

function isDirtyEditorTab(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string,
  tab: MobileEditorSessionTab
): boolean {
  if (tab.mode === 'markdown-preview') {
    return false
  }
  if (tab.mode === 'diff') {
    return Boolean(tab.isDirty)
  }
  const files = session?.openFilesByWorktree?.[worktreeId]
  const tabs = session?.unifiedTabs?.[worktreeId] ?? []
  const unifiedTab = tabs.find((entry) => entry.id === tab.id)
  if (unifiedTab) {
    if (unifiedTab.contentType !== 'editor') {
      return false
    }
    const file = editorTabFile({ worktreeId, tabs, editorFiles: files }, unifiedTab.entityId)
    return Boolean(tab.isDirty) || (file !== undefined && holdsUnsavedText(file))
  }
  return Boolean(tab.isDirty)
}
