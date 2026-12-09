import { browserPageDocLocationsEqual } from '../../../../../shared/browser/workspaces/browser-page-doc-location'
import { openPlannedFileBrowserLink } from './file-preview-link-open'
import type { FileBrowserLinkTarget } from './file-preview-link-open'
import { toast } from 'sonner'
import { absolutePathToFileUri } from '@/components/editor/markdown/link-routing/markdown-internal-links'
import { getWorkspaceClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { webClientDocPreviewRefusal } from '@/lib/browser/documents/doc-preview-web-client'
import { useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { basename } from '@/lib/path'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { activateBrowserWorkspaceTab } from '@/lib/browser/workspace/browser-workspace-tab-activation'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import {
  remoteFileBrowserUnsupportedMessage,
  twinFileBrowserUnsupportedMessage
} from '@/lib/browser/documents/workspace-file-browser-open-target'
import { useAppStore } from '@/store/index'
import { sideGroupPlacement } from './side-group-placement'
import { sshHostWithoutServerMessage } from '../../../../../shared/project/host-setup/project-host-setup-target'
import { findReusableRightSplitGroupId } from '@/lib/simulator/tabs/emulator-right-split-target'
import '../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { findWorkspaceShowingDoc } from './workspace-doc-tab-lookup'
import type {
  BrowserLinkOpenContext,
  BrowserOpenOutcome
} from '../navigation/browser-link-destination'
import type { AppState } from '@/store/types'
import type { CreateBrowserTabOptions } from '@/store/slices/browser/browser-slice-contract'

export type PreviewableLanguage = 'html'

function getLocalFilePreviewPlan(
  state: AppState,
  worktreeId: string,
  filePath: string
): WorkspaceFilePreviewPlan {
  const availability = getWorkspaceClientCreationActionPolicy(state, worktreeId)['managed-browser']
  if (availability.state !== 'enabled') {
    return { status: 'unsupported', message: availability.reason, reason: 'no-channel' }
  }
  return {
    status: 'browser-tab',
    url: absolutePathToFileUri(filePath),
    title: basename(filePath) || filePath
  }
}

/** Use embedded browser tabs locally; remote documents require this desktop’s granted orca-preview scheme because client guests refuse file: and local file URLs would read the wrong machine. */
export type WorkspaceFilePreviewPlan =
  | { status: 'browser-tab'; url: string; title: string }
  | { status: 'doc-preview' }
  | { status: 'unsupported'; message: string; reason: 'no-channel' }

export function getWorkspaceFilePreviewPlan(
  state: AppState,
  worktreeId: string,
  filePath: string,
  clientLocal = false
): WorkspaceFilePreviewPlan {
  if (clientLocal) {
    return getLocalFilePreviewPlan(state, worktreeId, filePath)
  }
  // Why: a twin reads as "no server" below, which would open this machine's copy of the path.
  if (isTwinWorkspace(state, worktreeId)) {
    return {
      status: 'unsupported',
      message: twinFileBrowserUnsupportedMessage(),
      reason: 'no-channel'
    }
  }
  const connectionId = getConnectionIdForFileFromState(state, worktreeId, filePath)
  if (connectionId === undefined) {
    // Unresolved ownership cannot choose a channel; local fallback would read a remote path on this machine.
    return {
      status: 'unsupported',
      message: remoteFileBrowserUnsupportedMessage(),
      reason: 'no-channel'
    }
  }
  // Document preview needs no remote browser/screencast capability.
  if (runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)) {
    return webClientDocPreviewRefusal() ?? { status: 'doc-preview' }
  }
  if (connectionId !== null) {
    // Only an SSH host's Orca server reads its files; a host without one has nothing to preview from.
    return {
      status: 'unsupported',
      message: sshHostWithoutServerMessage(state.sshTargetLabels.get(connectionId) || connectionId),
      reason: 'no-channel'
    }
  }
  const availability = getWorkspaceClientCreationActionPolicy(state, worktreeId)['managed-browser']
  if (availability.state !== 'enabled') {
    return { status: 'unsupported', message: availability.reason, reason: 'no-channel' }
  }
  return {
    status: 'browser-tab',
    url: absolutePathToFileUri(filePath),
    title: basename(filePath) || filePath
  }
}

export function canShowWorkspaceFileBrowserAction(
  state: AppState,
  worktreeId: string,
  filePath: string
): boolean {
  const plan = getWorkspaceFilePreviewPlan(state, worktreeId, filePath)
  return plan.status !== 'unsupported'
}

const NO_BROWSER_ACTION_INPUTS = {}

export function useWorkspaceFileBrowserActionPredicate(
  worktreeId: string | null
): (filePath: string) => boolean {
  // Subscribe only to trigger rerenders; use the action’s live plan for visibility so the rules cannot drift and handlers retain stable identity.
  useAppStore(
    useShallow((state) =>
      // No workspace, no question: a row that never asks must not rerender on catalog changes.
      worktreeId
        ? {
            managedBrowser: getWorkspaceClientCreationActionPolicy(state, worktreeId)[
              'managed-browser'
            ].state,
            runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId),
            folderWorkspaces: selectFolderWorkspaces(state),
            projectGroups: state.projectGroups,
            repos: state.repos,
            worktreesByRepo: selectWorktreesByRepo(state)
          }
        : NO_BROWSER_ACTION_INPUTS
    )
  )
  return useCallback(
    (filePath: string) =>
      worktreeId
        ? canShowWorkspaceFileBrowserAction(useAppStore.getState(), worktreeId, filePath)
        : false,
    [worktreeId]
  )
}

function openDocPreviewTab(
  state: AppState,
  params: {
    filePath: string
    worktreeId: string
    activate: boolean
    placementWorkspaceId?: string
  },
  placement?: Pick<CreateBrowserTabOptions, 'targetGroupId' | 'split' | 'placementFixed'>
): void {
  const docLocation = {
    kind: 'workspace-doc' as const,
    worktreeId: params.worktreeId,
    filePath: params.filePath
  }
  // Reuse the document’s tab; opening another would mint a second grant for the same file.
  const placementWorkspaceId = params.placementWorkspaceId ?? params.worktreeId
  const existing =
    placementWorkspaceId === params.worktreeId
      ? findWorkspaceShowingDoc(state, docLocation)
      : (state.browserTabsByWorktree[placementWorkspaceId] ?? []).flatMap((tab) => {
          const page = (state.browserPagesByWorkspace[tab.id] ?? []).find((candidate) =>
            browserPageDocLocationsEqual(candidate.docLocation ?? null, docLocation)
          )
          return page ? [{ workspaceId: tab.id, pageId: page.id }] : []
        })[0]
  if (existing) {
    if (
      !params.activate ||
      !activateBrowserWorkspaceTab({
        worktreeId: placementWorkspaceId,
        ...existing
      })
    ) {
      state.setActiveBrowserTab(existing.workspaceId)
      state.setActiveBrowserPage(existing.workspaceId, existing.pageId)
    }
    return
  }
  state.createBrowserTab(placementWorkspaceId, ORCA_BROWSER_BLANK_URL, {
    docLocation,
    title: basename(params.filePath) || params.filePath,
    ...placement,
    // The preview grant is minted on this desktop, so the page stays explicitly client-local even for remote worktrees.
    browserRuntimeEnvironmentId: null,
    // Foreground file opens follow the reader; side previews must leave their source visible.
    activate: params.activate
  })
}

export function openFileInBrowserTab(
  params: FileBrowserLinkTarget & {
    targetGroupId?: string
    clientLocal?: boolean
    linkContext?: BrowserLinkOpenContext
    onLinkOutcome?: (outcome: BrowserOpenOutcome) => void
  }
): WorkspaceFilePreviewPlan {
  const state = useAppStore.getState()
  const plan = getWorkspaceFilePreviewPlan(
    state,
    params.worktreeId,
    params.filePath,
    params.clientLocal
  )
  if (plan.status === 'unsupported') {
    params.onLinkOutcome?.({ status: 'unsupported' })
    return plan
  }
  if (params.linkContext) {
    void openPlannedFileBrowserLink(state, params, plan, params.linkContext, (current) => {
      const currentPlan = getWorkspaceFilePreviewPlan(
        current,
        params.worktreeId,
        params.filePath,
        params.clientLocal
      )
      return (
        currentPlan.status === plan.status &&
        (currentPlan.status !== 'browser-tab' ||
          (plan.status === 'browser-tab' && currentPlan.url === plan.url))
      )
    }).then((outcome) => params.onLinkOutcome?.(outcome))
    return plan
  }
  if (plan.status === 'doc-preview') {
    openDocPreviewTab(state, { ...params, activate: true }, { targetGroupId: params.targetGroupId })
    return plan
  }

  // Same pane as the doc-preview branch: a folder workspace's attached repo opens in the folder.
  state.createBrowserTab(params.placementWorkspaceId ?? params.worktreeId, plan.url, {
    title: plan.title,
    ...(params.targetGroupId ? { targetGroupId: params.targetGroupId } : {}),
    activate: true,
    // Why null: this plan is only a desktop file: URL; a remote placement host could not read it.
    browserRuntimeEnvironmentId: null
  })
  return plan
}

export function canPreviewLanguage(language: string): language is PreviewableLanguage {
  return language === 'html'
}

// Use/create the group to the right so side preview keeps the source editor visible.
export function openFilePreviewToSide(params: {
  language: string
  filePath: string
  worktreeId: string
  sourceGroupId: string | null
  placementWorkspaceId?: string
}): void {
  if (!canPreviewLanguage(params.language)) {
    return
  }

  const state = useAppStore.getState()
  const worktreeId = params.placementWorkspaceId ?? params.worktreeId
  const plan = getWorkspaceFilePreviewPlan(state, params.worktreeId, params.filePath)
  if (plan.status === 'unsupported') {
    toast.error(plan.message)
    return
  }

  const side = sideGroupPlacement(state, worktreeId, params.sourceGroupId)
  if (!side) {
    return
  }
  const { sourceGroupId } = side

  // Why the right sibling only: the preview must sit to the RIGHT of its source.
  const existingSibling = findReusableRightSplitGroupId(
    state.layoutByWorktree[worktreeId],
    sourceGroupId
  )
  // Why the unfocused split on a paired workspace: the preview opens in the background, and a host
  // snapshot reads an activated empty group as a terminal pane.
  const activate = !runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  // Why placementFixed: the right split was chosen on purpose; automatic placement must not flip it.
  const placement = {
    ...(existingSibling
      ? { targetGroupId: existingSibling }
      : { split: { sourceGroupId, splitDirection: 'right' as const, activate } }),
    placementFixed: true
  }

  if (plan.status === 'doc-preview') {
    openDocPreviewTab(
      state,
      {
        filePath: params.filePath,
        worktreeId: params.worktreeId,
        placementWorkspaceId: worktreeId,
        activate: false
      },
      placement
    )
    return
  }

  state.createBrowserTab(worktreeId, plan.url, {
    title: plan.title,
    ...placement,
    activate: true,
    // Why null: a desktop file: URL; a folder pane on a remote host could not read it.
    browserRuntimeEnvironmentId: null
  })
}
