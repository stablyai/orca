// What a flush's builds keep as the window drew it, for one frame source.

import {
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isWorkspaceOwnedByThisWindow,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { windowHostId } from '@/lib/workspace/ownership/window-ownership-host'
import type { AppState } from '@/store/types'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { pairedFloatingChatIds } from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import { eitherHeld } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { isTabPaneTreeHeld } from '../intents/layout-owner-pane-tree-holds'
import { takeTabRowFields } from '../intents/layout-owner-pane-intents'
import { isDrawnGroupLayoutHeld, isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import { hostedTabsHiddenBy } from './other-desktop-browser-tabs'
import type { DrawnFilesElsewhere } from './drawn-files-elsewhere'
import { isFileGivenAway } from '@/runtime/window-ownership/files-given-away'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { LayoutFrameSource } from './layout-frame-stream'
import type { LayoutFrameBuildHolds } from './workspace-layout-frame-builds'

const WINDOW_HELD = { isTabHeld: isDrawnTabHeld, isGroupLayoutHeld: isDrawnGroupLayoutHeld }

function pairedChatHolds(state: AppState) {
  const isHeld = (workspace: string, id: string): boolean =>
    pairedFloatingChatIds(state, workspace).has(id)
  return pairedFloatingChatIds(state, FLOATING_TERMINAL_WORKTREE_ID).size > 0
    ? { isTabHeld: isHeld, isGroupLayoutHeld: () => false, keepsInMainGroups: isHeld }
    : undefined
}

/** The host of a workspace in this computer's own frames, which also carry direct SSH ones. */
function localFrameHostId(state: AppState, key: string): ExecutionHostId | null {
  const hostId = windowHostId(state, key)
  // A paired server's copy of the workspace has its own frames.
  return parseExecutionHostId(hostId)?.kind === 'runtime' ? null : hostId
}

const environmentIdOf = ({ target, subscribeParams }: LayoutFrameSource): string | undefined =>
  target.kind === 'environment' ? target.environmentId : subscribeParams?.environmentId

function frameHostId(
  source: LayoutFrameSource,
  state: AppState,
  key: string
): ExecutionHostId | null {
  const environmentId = environmentIdOf(source)
  return environmentId ? toRuntimeExecutionHostId(environmentId) : localFrameHostId(state, key)
}

/** Null for a workspace another source's frames show. */
export function frameWorkspaceIdentity(
  source: LayoutFrameSource,
  state: AppState,
  key: string
): WorkspaceIdentity | null {
  const hostId = frameHostId(source, state, key)
  return hostId && workspaceIdentityForRenderer(key, hostId)
}

/** `rowFieldsTaken` collects the window's own fields each new row took. */
export function layoutFrameSourceHolds(
  source: LayoutFrameSource,
  state: AppState,
  rowFieldsTaken: Map<string, Partial<TerminalTab>>,
  drawnElsewhere?: DrawnFilesElsewhere,
  redrawsFloating = false
): LayoutFrameBuildHolds & { hostIdOf: (key: string) => ExecutionHostId | null } {
  const isRemote = Boolean(environmentIdOf(source))
  const hostIdOf = (key: string) => frameHostId(source, state, key)
  const pairedChats = redrawsFloating ? pairedChatHolds(state) : undefined
  return {
    keepsTerminalLayout: isTabPaneTreeHeld,
    held: eitherHeld(eitherHeld(WINDOW_HELD, pairedChats), source.heldTabs),
    hidesHosted: isRemote ? 'desktopOnly' : hostedTabsHiddenBy(source.target),
    bindsRows: isRemote,
    draftsOnArrivalOnly: isRemote,
    arrivingFiles: source.arrivingFiles,
    isShownInAnotherWindow: (key, isFileElsewhere) =>
      isShownInAnotherWindow(key, hostIdOf(key), isFileElsewhere),
    showedFileAlone: (key, filePath) =>
      drawnElsewhere?.showedAlone(key, hostIdOf(key), filePath) === true &&
      !isFileGivenAway(workspaceIdentityForRenderer(key, hostIdOf(key)), filePath),
    hostIdOf,
    newRowFields: (tabId) => {
      const fields = takeTabRowFields(tabId)
      if (fields) {
        rowFieldsTaken.set(tabId, fields)
      }
      return fields
    }
  }
}

/** Another window shows the workspace, or some of its tabs. `isFileElsewhere`: what the frame says of one file. */
export function isShownInAnotherWindow(
  key: string,
  hostId: ExecutionHostId | null,
  isFileElsewhere?: boolean
): boolean {
  const { splitByWorkspace } = getWindowOwnershipSnapshot()
  return (
    // Until it knows the owners, a second window counts every workspace as not its own.
    (hasWindowOwnershipSnapshotHydrated() && !isWorkspaceOwnedByThisWindow(key, hostId)) ||
    // Frames tell of a tab's move to another window before the ownership does.
    (isFileElsewhere ??
      Boolean(splitByWorkspace?.[workspaceIdentityForRenderer(key, hostId)]?.length))
  )
}
