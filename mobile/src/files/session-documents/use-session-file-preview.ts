import { useState } from 'react'
import { mobileBrowserDocumentPath } from '../../browser/pane-view/browser-url'
import { workspaceDraftRowKey } from '../../drafts/durable-draft-rows'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { isCaseInsensitiveRuntimeRoot } from '../../../../src/shared/file-access/cross-platform-path'
import type { MobileSessionController } from '../../session/use-mobile-session-controller'

export function useSessionFilePreview(
  controller: MobileSessionController,
  executionHost: ExecutionHostId | undefined
) {
  const [sharedPage, setSharedPage] = useState<string | null>(null)
  const { activeFileTab, activeBrowserTab, browserScreencastSupported, worktreePath } = controller
  const foldCase = worktreePath !== null && isCaseInsensitiveRuntimeRoot(worktreePath)
  const sameFile = (path: string | null, entry: string) =>
    foldCase ? path?.toLowerCase() === entry.toLowerCase() : path === entry
  const matching =
    activeFileTab && browserScreencastSupported !== false
      ? controller.sessionTabs.find(
          (tab) =>
            tab.type === 'browser' &&
            tab.browserPageId &&
            !tab.clientHost &&
            sameFile(mobileBrowserDocumentPath(tab.url, worktreePath), activeFileTab.relativePath)
        )
      : undefined
  const takesNotes =
    activeFileTab?.diffSource === 'staged' || activeFileTab?.diffSource === 'unstaged'
  return {
    notes:
      takesNotes && activeFileTab
        ? {
            noteDraftKey: workspaceDraftRowKey(
              'fileNote',
              { hostId: controller.hostId, executionHost, worktreeId: controller.worktreeId },
              activeFileTab.relativePath
            ),
            diffCommentActions: {
              comments: controller.diffComments,
              sendingCommentIds: controller.sendingDiffCommentIds,
              busy: controller.diffCommentBusy,
              onAdd: controller.addDiffCommentForFile,
              onCopyAll: controller.copyDiffCommentsToClipboard,
              onSendAll: controller.sendDiffCommentsToAgent,
              onDelete: controller.deleteDiffCommentForFile
            }
          }
        : undefined,
    onOpenSharedDesktop:
      matching?.type === 'browser'
        ? () => {
            setSharedPage(matching.browserPageId)
            controller.switchSessionTab(matching)
          }
        : undefined,
    startInSharedDesktop: sharedPage !== null && activeBrowserTab?.browserPageId === sharedPage
  }
}
