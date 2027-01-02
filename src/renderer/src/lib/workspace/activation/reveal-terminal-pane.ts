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
import {
  FRAME_DRAWN_FOLLOW_INTENT_TTL_MS,
  resolveDrawnTerminalTab
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { isServerFrameDrawnWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { followFrameDrawnTargetWhenDrawn } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-workspace-follow'
import { captureWebSessionIntentOwner } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import {
  recordWebSessionFocusIntent,
  resolveWebSessionVisibleTabId
} from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  SHOWN_TERMINAL_PANE_TIMEOUT_MS,
  waitForShownTerminalPane,
  type WaitForShownTerminalPaneOptions
} from './shown-terminal-pane'
import {
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { TerminalPaneRevealTarget } from '#shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'

type RevealOptions = Pick<WorkspaceRevealOptions, 'showWorkspaceList'> & {
  skipOwnerActivation?: boolean
  pendingFollowExpiresAt?: number
  signal?: AbortSignal
}

type TerminalPaneRevealStart =
  | { status: 'refused' }
  | { status: 'sent-to-owner-window' }
  | { status: 'started-here'; cancelPendingFollow: () => void }

/** Reveal through the workspace dispatcher on local/SSH/server/floating owners. Bare setActiveWorktree skips terminal view, sleeping resume and surface seeding, leaving parked SSH workspaces empty (#16731). Return false for unknown workspaces. */
export function revealTerminalPane(
  target: TerminalPaneRevealTarget,
  options?: Pick<WorkspaceRevealOptions, 'showWorkspaceList'> & { skipOwnerActivation?: boolean }
): boolean {
  return startTerminalPaneReveal(target, options).status !== 'refused'
}

/** True only once the pane is on screen: a paired server can name a tab this window has yet to draw. */
export async function revealTerminalPaneUntilShown(
  target: TerminalPaneRevealTarget,
  options?: WaitForShownTerminalPaneOptions
): Promise<boolean> {
  if (
    options?.signal?.aborted ||
    (options?.deadlineAtMs !== undefined && Date.now() >= options.deadlineAtMs)
  ) {
    return false
  }
  const pendingFollowExpiresAt =
    options?.deadlineAtMs !== undefined
      ? Math.min(options.deadlineAtMs, Date.now() + SHOWN_TERMINAL_PANE_TIMEOUT_MS)
      : Date.now() + SHOWN_TERMINAL_PANE_TIMEOUT_MS
  const revealAbort = new AbortController()
  const onParentAbort = (): void => revealAbort.abort()
  options?.signal?.addEventListener('abort', onParentAbort, { once: true })
  let start: TerminalPaneRevealStart
  try {
    start = startTerminalPaneReveal(target, {
      pendingFollowExpiresAt,
      signal: revealAbort.signal
    })
  } catch (error) {
    options?.signal?.removeEventListener('abort', onParentAbort)
    revealAbort.abort()
    throw error
  }
  if (start.status !== 'started-here') {
    options?.signal?.removeEventListener('abort', onParentAbort)
    return start.status !== 'refused'
  }
  try {
    const shown = await waitForShownTerminalPane(target, {
      ...options,
      signal: revealAbort.signal
    })
    if (!shown) {
      revealAbort.abort()
      start.cancelPendingFollow()
    }
    return shown
  } catch (error) {
    revealAbort.abort()
    start.cancelPendingFollow()
    throw error
  } finally {
    options?.signal?.removeEventListener('abort', onParentAbort)
  }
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
    return { status: 'sent-to-owner-window' }
  }
  const { skipOwnerActivation, pendingFollowExpiresAt, signal, ...reveal } = options ?? {}
  const activated = activateAndRevealWorkspace(target.worktreeId, {
    ...reveal,
    ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
  })
  if (activated === false) {
    return { status: 'refused' }
  }
  const host = parseExecutionHostId(hostId)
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
        undefined,
        undefined,
        {
          ...(signal ? { signal } : {}),
          ...(pendingFollowExpiresAt !== undefined
            ? { focusIntentExpiresAt: pendingFollowExpiresAt }
            : {})
        }
      )
    }
  }
  const state = useAppStore.getState()
  let cancelPendingFollow: () => void = () => {}
  if (
    host?.kind === 'runtime' &&
    !resolveDrawnTerminalTab(state, target.worktreeId, target.tabId, target.leafId)
  ) {
    if (isServerFrameDrawnWorkspace(host.environmentId, target.worktreeId)) {
      cancelPendingFollow = followFrameDrawnTargetWhenDrawn(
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
            },
        pendingFollowExpiresAt !== undefined ? { expiresAt: pendingFollowExpiresAt } : undefined
      )
    } else if (isChat) {
      // Mirrored (non-frame-drawn) workspaces select arriving chats via WebSessionFocusIntent.
      cancelPendingFollow = recordWebSessionFocusIntent(
        captureWebSessionIntentOwner(host.environmentId),
        target.worktreeId,
        target.tabId,
        undefined,
        resolveWebSessionVisibleTabId(state, target.worktreeId),
        undefined,
        pendingFollowExpiresAt ?? Date.now() + FRAME_DRAWN_FOLLOW_INTENT_TTL_MS
      )
    }
  }
  return { status: 'started-here', cancelPendingFollow }
}
