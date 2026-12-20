// Closes a mobile/paired editor session tab: tries the host window when it owns the workspace,
// falling back to main's layout or headless session retirement when the window has not mounted it.
import type {
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { SESSION_TAB_NOT_FOUND_ERROR } from '../../../../shared/workspace-layout/client-views/session-tab-close'
import { editorTabFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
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
  closeSessionTabInWindow?: (
    tabId: string,
    worktreeId: string,
    options?: { force?: boolean }
  ) => void | Promise<void>
  ownsMainLayoutTab: (worktreeId: string, tabId: string) => boolean
  applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
}

export async function closeMobileEditorSessionTab(
  host: HeadlessEditorRetirementHost,
  ops: MobileEditorSessionCloseOps,
  worktreeId: string,
  tab: MobileEditorSessionTab,
  force: boolean | undefined,
  allowWindowEditorForce?: boolean
): Promise<void> {
  let windowError: Error | undefined
  if (windowOwns(worktreeId) && ops.closeSessionTabInWindow) {
    try {
      const forwardForce = Boolean(force && allowWindowEditorForce !== false)
      await ops.closeSessionTabInWindow(
        tab.id,
        worktreeId,
        forwardForce ? { force: true } : undefined
      )
      return
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          (error.message === SESSION_TAB_NOT_FOUND_ERROR ||
            error.message === 'renderer_unavailable')
        )
      ) {
        throw error
      }
      windowError = error
    }
  }
  const closed =
    (await closeEditorRowInMainLayout(host, ops, worktreeId, tab, force)) ??
    retireHeadlessMobileSessionEditorTab(host, worktreeId, tab, force)
  if (!closed) {
    throw windowError ?? new Error('runtime_unavailable')
  }
}

async function closeEditorRowInMainLayout(
  host: HeadlessEditorRetirementHost,
  ops: MobileEditorSessionCloseOps,
  worktreeId: string,
  tab: MobileEditorSessionTab,
  force: boolean | undefined
): Promise<true | null> {
  if (!ops.ownsMainLayoutTab(worktreeId, tab.id)) {
    return null
  }
  const isDirty =
    !force && isDirtyEditorTab(host.getWorkspaceSessionForWorktree(worktreeId), worktreeId, tab)
  const reply = await ops.applyLayoutCommand({
    type: 'closeTabs',
    workspace: worktreeId,
    tabIds: [tab.id],
    ...(force
      ? { force: true }
      : { refusePinned: true, ...(isDirty ? { dirtyTabIds: [tab.id] } : {}) })
  })
  if (!reply.ok && reply.code === 'workspace_not_found') {
    return null
  }
  const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
  if (refusal) {
    throw new Error(refusal)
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
    return Boolean(tab.isDirty) || file?.dirtyDraftContent !== undefined
  }
  return Boolean(tab.isDirty)
}
