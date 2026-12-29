import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { WorkspaceRevealOptions } from '@/lib/workspace/activation/worktree-activation-outcome'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import {
  isTabOwnedByThisWindow,
  selectInOwnerWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'
import { resolveDrawnTerminalTab } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { followFrameDrawnTargetWhenDrawn } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-workspace-follow'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { waitForShownTerminalPane } from './shown-terminal-pane'
import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { TerminalPaneRevealTarget } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'

type RevealOptions = Pick<WorkspaceRevealOptions, 'showWorkspaceList'> & {
  skipOwnerActivation?: boolean
}

type TerminalPaneRevealStart = 'refused' | 'sent-to-owner-window' | 'started-here'

/** The environment the caller named: null for a named local or SSH host, undefined when none was named. */
function namedEnvironmentId(target: TerminalPaneRevealTarget): string | null | undefined {
  const host = parseExecutionHostId(target.executionHostId)
  return host ? (host.kind === 'runtime' ? host.environmentId : null) : undefined
}

/** Map host terminal IDs to prefixed client mirrors before reveal; leaf IDs remain stable. */
function toWindowTarget(target: TerminalPaneRevealTarget): TerminalPaneRevealTarget {
  // A chat keeps its host id, and has no split panes.
  if (isStructuredAgentSessionHostTabId(target.tabId)) {
    return { ...target, leafId: null }
  }
  const state = useAppStore.getState()
  const named = namedEnvironmentId(target)
  // Why: reveal only focuses a tab; a twin keeps the id the caller named.
  const environmentId =
    named === undefined ? runtimeEnvironmentIdUnlessTwin(state, target.worktreeId) : named
  const drawnHere = state.tabsByWorktree[target.worktreeId]?.some((tab) => tab.id === target.tabId)
  return environmentId && !drawnHere && !isWebTerminalSurfaceTabId(target.tabId)
    ? { ...target, tabId: toWebTerminalSurfaceTabId(target.tabId) }
    : target
}

/** Reveal through the workspace dispatcher on local/SSH/server/floating owners. Bare setActiveWorktree skips terminal view, sleeping resume and surface seeding, leaving parked SSH workspaces empty (#16731). Return false for unknown workspaces. */
export function revealTerminalPane(
  target: TerminalPaneRevealTarget,
  options?: RevealOptions
): boolean {
  return startTerminalPaneReveal(toWindowTarget(target), options) !== 'refused'
}

/** True only once the pane is on screen: a paired server can name a tab this window has yet to draw. */
export async function revealTerminalPaneUntilShown(
  target: TerminalPaneRevealTarget
): Promise<boolean> {
  const windowTarget = toWindowTarget(target)
  const start = startTerminalPaneReveal(windowTarget)
  return start === 'started-here' ? waitForShownTerminalPane(windowTarget) : start !== 'refused'
}

function startTerminalPaneReveal(
  target: TerminalPaneRevealTarget,
  options?: RevealOptions
): TerminalPaneRevealStart {
  // Why: a null hint would key SSH/runtime workspaces as local; resolve it like setActiveWorktree.
  const hostId =
    target.executionHostId ??
    findKnownWorktreeById(useAppStore.getState(), target.worktreeId)?.hostId
  if (
    !isTabOwnedByThisWindow(target.worktreeId, target.tabId, hostId) &&
    // Why: a tab moved to another window is drawn there; raise that window on the tab, like the tab switcher.
    selectInOwnerWindow(workspaceRefForRenderer(target.worktreeId, hostId), target.tabId)
  ) {
    return 'sent-to-owner-window'
  }
  const { skipOwnerActivation, ...reveal } = options ?? {}
  const activated = activateAndRevealWorkspace(target.worktreeId, {
    ...reveal,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
  })
  if (activated === false) {
    return 'refused'
  }
  const isChat = isStructuredAgentSessionHostTabId(target.tabId)
  if (!isChat) {
    activateTabAndFocusPane(target.tabId, target.leafId, {
      flashFocusedPane: true,
      collapseExpandedPane: true
    })
    if (!skipOwnerActivation) {
      activateTerminalTabOnOwner(
        target.worktreeId,
        target.tabId,
        target.leafId,
        namedEnvironmentId(target)
      )
    }
  }
  const state = useAppStore.getState()
  const host = parseExecutionHostId(hostId)
  if (
    host?.kind === 'runtime' &&
    !resolveDrawnTerminalTab(state, target.worktreeId, target.tabId, target.leafId)
  ) {
    followFrameDrawnTargetWhenDrawn(
      state,
      host.environmentId,
      target.worktreeId,
      isChat
        ? {
            kind: 'agent-session',
            hostTabId: target.tabId,
            sessionId: target.tabId.slice(structuredAgentSessionHostTabId('').length)
          }
        : {
            kind: 'terminal',
            desktopTabId: target.tabId,
            ...(target.leafId ? { leafId: target.leafId } : {})
          }
    )
  }
  return 'started-here'
}
