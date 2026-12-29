import { useMemo } from 'react'
import { getRelativePathInsideRoot } from '@/lib/path'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectWorktreeHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useShallow } from '@/store/shallow'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { HtmlDocPreview } from './HtmlDocPreview'
import { usePreviewFullscreen } from '@/components/editor/panel/use-preview-fullscreen'
import type { BrowserChromeShortcutScope } from '../describe-page/browser-page-types'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'

/** Document previews replace the whole URL pane because document state supplies chrome, history and identity. */
export function WorkspaceDocPagePane({
  page,
  isActive,
  chromeShortcutScope
}: {
  page: BrowserPage
  isActive: boolean
  chromeShortcutScope: BrowserChromeShortcutScope
}): React.JSX.Element | null {
  const docLocation = page.docLocation ?? null
  const worktreeId = docLocation?.worktreeId ?? page.worktreeId
  const filePath = docLocation?.filePath ?? ''
  // Resolve current ownership; persisted pages may predate pairing or SSH reconnects.
  const { worktreeRoot, runtimeEnvironmentId, hostLabel } = useAppStoreFields(
    [...workspaceOwnerKeys, ...EXECUTION_HOST_LABEL_FIELDS, 'floatingWorkspacePath'],
    useShallow((store) => ({
      worktreeRoot: findKnownWorktreeById(store, worktreeId)?.path ?? null,
      runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(store, worktreeId),
      hostLabel: selectWorktreeHostDisplayLabel(store, worktreeId)
    }))
  )
  const relativePath = useMemo(
    () => getRelativePathInsideRoot(filePath, worktreeRoot) ?? filePath,
    [filePath, worktreeRoot]
  )
  // Retained previews can sit behind terminals/editors; only the reader’s active surface may take guest focus.
  // Why the page's workspace: a folder pane can show an attached worktree's file, and the
  // selection is recorded where the tab lives, not where the document is read from.
  const placementWorkspaceId = page.worktreeId
  const isReaderSurface = useAppStoreFields(
    ['activeTabTypeByWorktree', 'activeBrowserTabIdByWorktree'],
    (store) =>
      store.activeTabTypeByWorktree[placementWorkspaceId] === 'browser' &&
      store.activeBrowserTabIdByWorktree[placementWorkspaceId] === page.workspaceId
  )

  const { isFullscreen, toggleFullscreen, exitFullscreen } = usePreviewFullscreen({
    surfaceId: `doc-preview:${page.id}`,
    enabled: Boolean(docLocation),
    isVisible: isActive,
    isFocused: chromeShortcutScope === 'focused' || chromeShortcutScope === 'owned-target-focused'
  })

  if (!docLocation) {
    return null
  }

  return (
    // Retain inactive guests, scroll position and in-flight grabs, matching URL panes.
    <div
      data-workspace-doc-pane=""
      className="absolute inset-0 z-10 isolate flex min-h-0 flex-col"
      hidden={!isActive}
    >
      <HtmlDocPreview
        isActive={isActive}
        chromeShortcutScope={chromeShortcutScope}
        holdsGuestFocus={isActive && isReaderSurface}
        previewId={page.id}
        browserWorkspaceId={page.workspaceId}
        filePath={filePath}
        relativePath={relativePath}
        worktreeId={worktreeId}
        worktreeRoot={worktreeRoot}
        hostLabel={hostLabel}
        runtimeEnvironmentId={runtimeEnvironmentId}
        convertedFrom={page.convertedFrom ?? null}
        convertedTo={page.convertedTo ?? null}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
        onExitFullscreen={exitFullscreen}
      />
    </div>
  )
}
