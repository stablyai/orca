// One-click open for a completed item's bot-folder deliverable (HTML -> Orca Browser, PDF -> editor),
// bypassing LinkActionPopover while reusing the exact bot-folder containment boundary.
import { isHtmlFilePath } from '@/lib/files/open/local-html-file-destinations'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import type { TerminalFileLinkActionDeps } from '@/components/terminal-pane/links/files/terminal-file-link-actions'
import { canShowWorkspaceFileBrowserAction } from '@/lib/browser/documents/file-preview'
import { showFileOrcaBrowserOpenFailureToast } from '@/lib/files/open/native-chat-file-link-toasts'
import { useAppStore } from '@/store'
import {
  botItemFileDeps,
  createBotItemOwnerRoute,
  refuseBotItemFile,
  resolveBotItemFileTarget,
  type BotItemFileContext
} from './bot-item-file-open'

export function openBotItemDeliverableDirect(path: string, context: BotItemFileContext): boolean {
  const resolved = resolveBotItemFileTarget(path, context)
  if (!resolved) {
    refuseBotItemFile(path)
    return false
  }
  const state = useAppStore.getState()
  const baseDeps = botItemFileDeps(path, resolved, context)
  const routeBot =
    baseDeps.worktreeId === resolved.confineTo.worktreeId
      ? (resolved.siblingBot ?? context.ownerBot)
      : undefined
  const deps: TerminalFileLinkActionDeps = {
    ...baseDeps,
    ...(routeBot ? { openInOwnerWindow: createBotItemOwnerRoute(routeBot, true) } : {})
  }
  const openInBrowser =
    isHtmlFilePath(resolved.filePath) &&
    canShowWorkspaceFileBrowserAction(state, baseDeps.worktreeId, resolved.filePath)
  openDetectedFilePath(resolved.filePath, null, null, {
    ...deps,
    openWithSystemDefault: false,
    ...(openInBrowser
      ? {
          explicitDestination: 'orca-browser' as const,
          browserDestination: 'orca' as const,
          onBrowserOpenFailure: () => showFileOrcaBrowserOpenFailureToast(resolved.filePath)
        }
      : {})
  })
  return true
}
