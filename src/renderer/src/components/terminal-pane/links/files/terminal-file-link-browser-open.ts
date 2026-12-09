import { getWorkspaceClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { absolutePathToFileUri } from '@/components/editor/markdown/link-routing/markdown-internal-links'
import { useAppStore } from '@/store/index'
import { openPlannedFileBrowserLink } from '@/lib/browser/documents/file-preview-link-open'
import type { FileBrowserLinkTarget } from '@/lib/browser/documents/file-preview-link-open'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  getWorkspaceFilePreviewPlan,
  openFileInBrowserTab
} from '@/lib/browser/documents/file-preview'
import type {
  BrowserLinkOpenContext,
  BrowserOpenOutcome
} from '@/lib/browser/navigation/browser-link-destination'
import { terminalFileOpenFailure, type FileOpenFailure } from './terminal-file-open-failure'

export async function openResolvedHtmlFileInBrowser(
  params: FileBrowserLinkTarget & {
    clientLocal: boolean
    linkContext?: BrowserLinkOpenContext
  }
): Promise<BrowserOpenOutcome | null> {
  const state = useAppStore.getState()
  const url = absolutePathToFileUri(params.filePath)
  const title = params.filePath.split(/[/\\]/).pop() ?? params.filePath
  if (params.linkContext) {
    const context = params.clientLocal
      ? { ...params.linkContext, linkIntent: null }
      : params.linkContext
    // A client-local discovery from a remote source changes file scope, even in the same wrapper workspace.
    if (params.clientLocal && params.linkContext.linkIntent?.targetGroupId) {
      return { status: 'refused' }
    }
    return openPlannedFileBrowserLink(
      state,
      params,
      { status: 'browser-tab', url, title },
      context,
      (current) =>
        getWorkspaceClientCreationActionPolicy(current, params.worktreeId)['managed-browser']
          .state === 'enabled'
    )
  }
  if (params.worktreeId) {
    activateAndRevealWorkspace(params.worktreeId, { providesInitialSurface: true })
  }
  state.createBrowserTab(params.worktreeId, url, {
    title,
    activate: true,
    ...(params.clientLocal ? { browserRuntimeEnvironmentId: null } : {})
  })
  return null
}

type TerminalHtmlFileBrowserTarget = FileBrowserLinkTarget & {
  clientLocal: boolean
  canOpenWithSystemDefault: boolean
  linkContext?: BrowserLinkOpenContext
  refuseOpenInSourceGroup?: () => boolean
  onFailure: (failure: FileOpenFailure) => void
  /** Reports an outcome that showed no page; a superseded open is the newer click's to report. */
  onBrowserOpenFailure?: () => void
}

/** Returns true when the HTML link was opened or deliberately refused. */
export function openTerminalHtmlFileInBrowser(params: TerminalHtmlFileBrowserTarget): boolean {
  const complete = (outcome: BrowserOpenOutcome | null): void => {
    if (outcome?.status === 'refused' || outcome?.status === 'unsupported') {
      params.refuseOpenInSourceGroup?.()
    }
    if (
      outcome?.status === 'refused' ||
      outcome?.status === 'unsupported' ||
      outcome?.status === 'failed'
    ) {
      params.onBrowserOpenFailure?.()
    }
  }
  const reportError = (error: unknown): void => {
    if (params.onBrowserOpenFailure) {
      params.onBrowserOpenFailure()
    } else {
      params.onFailure(terminalFileOpenFailure(error))
    }
  }
  if (params.canOpenWithSystemDefault) {
    void openResolvedHtmlFileInBrowser(params).then(complete, reportError)
    return true
  }

  const state = useAppStore.getState()
  const plan = getWorkspaceFilePreviewPlan(state, params.worktreeId, params.filePath)
  if (plan.status !== 'doc-preview') {
    return false
  }
  if (params.linkContext) {
    void openPlannedFileBrowserLink(
      state,
      params,
      plan,
      params.linkContext,
      (current) =>
        getWorkspaceFilePreviewPlan(current, params.worktreeId, params.filePath).status ===
        'doc-preview'
    ).then(complete, reportError)
    return true
  }
  activateAndRevealWorkspace(params.worktreeId, { providesInitialSurface: true })
  openFileInBrowserTab({
    filePath: params.filePath,
    worktreeId: params.worktreeId
  })
  return true
}

export function isHtmlFilePath(filePath: string): boolean {
  return /\.html?$/i.test(filePath)
}
