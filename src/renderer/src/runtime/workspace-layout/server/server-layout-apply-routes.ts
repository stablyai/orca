// Leaf ownership registry for store-free senders: only paired workspaces currently drawn by server-layout-frames take server intents.

import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { GroupSide } from '#shared/workspace-layout/workspace-layout-command-types'

/** A workspace a server's frames draw, as `layout.apply` reaches that server's main. */
export type ServerLayoutApplyRoute = {
  environmentId: string
  /** A desktop tab id as the server names it; null when its frames hold no such tab. */
  serverTabId: (desktopTabId: string) => string | null
  /** A server tab id under desktop ids. */
  desktopTabId: (serverTabId: string) => string
  /** Draws the workspace from the server's frames again, over whatever the window drew. */
  redraw: () => void
  /** The server's main takes empty-group commands (LAYOUT_EMPTY_GROUPS_CAPABILITY). */
  holdsEmptyGroups?: boolean
  guardsAutomaticRestores?: boolean
  guardsDrawnGroupRatios?: boolean
  movesPanesToTabs?: boolean
  movesTabsToWorkspaces?: boolean
  /** The server's main honors openEditorTab's reuseTabId/replacePreviewTabId (LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY). */
  supportsExplicitEditorLifecycleTargets?: boolean
  /** Latest server-native published layout for this workspace (used for server entityId lookup). */
  serverLayout?: () => PublishedWorkspaceLayout | undefined
  /** Synchronously move a frame-drawn tab into a local split group when separate layout is active. */
  moveLocalTabToGroup?: (
    tabId: string,
    groupId: string,
    index?: number,
    activate?: boolean
  ) => boolean
  /** Create an empty local split group before stripping `split` from a separate-layout open command. */
  createLocalSplitGroup?: (groupId: string, besideGroupId: string, direction: GroupSide) => boolean
  /** Close a newly created empty local split group if the server refuses the open command. */
  closeLocalEmptyGroup?: (groupId: string) => boolean
}

/** Whose main answered a layout intent, and whose frames show the answer. */
export type LayoutApplyOrigin = {
  /** The stream key (layout-frame-position.ts) whose frames hold the answer. */
  framesKey: string
  /** A paired server's main took it: the window never makes the change itself. */
  routed: boolean
}

export const LOCAL_LAYOUT_APPLY_ORIGIN: LayoutApplyOrigin = { framesKey: 'local', routed: false }

type RouteProvider = (worktreeId: string) => ServerLayoutApplyRoute | null

const providers = new Map<string, RouteProvider>()

export function provideServerLayoutApplyRoutes(
  environmentId: string,
  provider: RouteProvider
): () => void {
  providers.set(environmentId, provider)
  return () => {
    if (providers.get(environmentId) === provider) {
      providers.delete(environmentId)
    }
  }
}

/** Null unless the server's frames draw the workspace now. */
export function serverLayoutApplyRoute(
  environmentId: string,
  worktreeId: string
): ServerLayoutApplyRoute | null {
  return providers.get(environmentId)?.(worktreeId) ?? null
}

/** True when `worktreeId` is currently drawn from a `layout.remoteClient.v1` paired server. */
export function isRemoteClientLayoutWorkspace(environmentId: string, worktreeId: string): boolean {
  return serverLayoutApplyRoute(environmentId, worktreeId) !== null
}

/** Draws a workspace from its server's frames again, over what the window drew; false when no
 *  server's frames draw it now. */
export function redrawServerLayoutWorkspace(environmentId: string, worktreeId: string): boolean {
  const route = serverLayoutApplyRoute(environmentId, worktreeId)
  route?.redraw()
  return route !== null
}
