import {
  BRIDGE_NEW_TERMINAL_ROUTE_PARAM,
  BRIDGE_OPEN_INTENT_ROUTE_PARAM
} from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { translate, type Translate } from '../i18n/mobile-i18n'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import { nextPaneIntent } from './session-pane-intent'

// Match desktop’s synthetic id: Floating Workspace has no backing repo/worktree and runs on the route's machine.
export const FLOATING_WORKSPACE_WORKTREE_ID = 'global-floating-terminal'

export const FLOATING_WORKSPACE_TITLE = 'Floating Workspace'

export function getFloatingWorkspaceTitle(t: Translate): string {
  return t('session.floatingWorkspace.title', 'Floating Workspace')
}

export function isFloatingWorkspaceWorktreeId(worktreeId: string | null | undefined): boolean {
  return worktreeId === FLOATING_WORKSPACE_WORKTREE_ID
}

// Seed name in the route before session tabs load; the sentinel id is the same on every runtime, so executionHost names the machine.
export function floatingWorkspaceSessionPath(
  hostId: string | undefined,
  options: { newTerminal?: boolean; executionHost?: ExecutionHostId } = {}
): string {
  const base = `/h/${hostId}/session/${FLOATING_WORKSPACE_WORKTREE_ID}?name=${encodeURIComponent(getFloatingWorkspaceTitle(translate))}&${BRIDGE_OPEN_INTENT_ROUTE_PARAM}=1`
  const withTerminal = options.newTerminal
    ? `${base}&${BRIDGE_NEW_TERMINAL_ROUTE_PARAM}=${encodeURIComponent(nextPaneIntent())}`
    : base
  return workspaceRouteHref(withTerminal, options.executionHost)
}
