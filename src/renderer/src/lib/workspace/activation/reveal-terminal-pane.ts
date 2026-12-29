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

/** Reveal through the workspace dispatcher on local/SSH/server/floating owners. Bare setActiveWorktree skips terminal view, sleeping resume and surface seeding, leaving parked SSH workspaces empty (#16731). Return false for unknown workspaces. */
export function revealTerminalPane(
  target: TerminalPaneRevealTarget,
  options?: RevealOptions
): boolean {
  return startTerminalPaneReveal(target, options) !== 'refused'
}

/** True only once the pane is on screen: a paired server can name a tab this window has yet to draw. */
export async function revealTerminalPaneUntilShown(
  target: TerminalPaneRevealTarget
): Promise<boolean> {
  const start = startTerminalPaneReveal(target)
  return start === 'started-here' ? waitForShownTerminalPane(target) : start !== 'refused'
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
      activateTerminalTabOnOwner(target.worktreeId, target.tabId, target.leafId)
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
