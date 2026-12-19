import type { AppState } from '../../../types'
import type {
  BrowserPageDocLocation,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { TabSplitTarget } from '../../tabs/tabs-slice-contract'

export type CreateBrowserTabOptions = {
  /** Link-only guard, checked before records and again at the unified-tab mutation. */
  validateLinkPlacement?: (state: AppState) => void
  activate?: boolean
  browserPageId?: string
  title?: string
  sessionProfileId?: string | null
  sessionPartition?: string | null
  // Place the new tab in a specific group (e.g. "Open Preview to the Side"); defaults to the worktree's active group.
  targetGroupId?: string
  /** Creates the tab in a new split group instead of targetGroupId. */
  split?: TabSplitTarget
  /** Client-local unified tab id of the source; the new tab lands right after it when still live. */
  afterTabId?: string
  /** Shows the tab in its pane without making it the active pane or browser surface. */
  showInGroup?: boolean
  /** Verified execution host for the new wrapper; unset keeps createUnifiedTab's active-workspace fallback. */
  executionHostId?: ExecutionHostId
  // Explicit "New Tab" focuses the address bar even with a real home URL; link-opened tabs leave it unset.
  focusAddressBar?: boolean
  browserRuntimeEnvironmentId?: string | null
  /** Creates a page that shows a workspace document instead of a URL. */
  docLocation?: BrowserPageDocLocation
  /** A placeholder's own record and tab-bar id: a server names its tab by the page (layout owner). */
  namedByPage?: true
}

export type CreateBrowserTab = {
  (
    worktreeId: string,
    url: string,
    options?: Omit<CreateBrowserTabOptions, 'split'> & { split?: undefined }
  ): BrowserWorkspace
  (worktreeId: string, url: string, options: CreateBrowserTabOptions): BrowserWorkspace | undefined
}
