import { SESSION_TAB_CLOSE_PINNED_ERROR } from '#shared/workspace-layout/client-views/session-tab-close'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSessionTabCloseReason
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { closeCapturedStructuredSession } from '../../agent-session/lifecycle/structured-session-captured-close'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { closeRenderedStructuredSessionTab } from './structured-session-renderer-close'
import {
  captureInstalledStructuredSessionSurface,
  type StructuredSessionSurfaceRuntime
} from '../../agent-session/lifecycle/structured-agent-session-close'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionTabCloseCause } from './structured-agent-session-tab-close-cause'
import { isReopenedChatTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
import type { QueuedChatTabChange } from './agent-session-tab-layout-queue'

type Surface = { worktreeId: string; tabId: string }

export function captureStructuredSessionPresentation(
  sessionId: string,
  input: {
    raw: Surface | null
    saved: NonNullable<WorkspaceSessionState['unifiedTabs']>
    pending: readonly QueuedChatTabChange[]
  }
): { raw: Surface | null; saved: Surface[] } {
  const saved = Object.entries(input.saved).flatMap(([worktreeId, tabs]) =>
    tabs.flatMap((tab) =>
      savedSessionId(tab) === sessionId ? [{ worktreeId, tabId: tab.id }] : []
    )
  )
  for (const queued of input.pending) {
    if ('open' in queued.change && queued.change.open.sessionId === sessionId) {
      saved.push({ worktreeId: queued.worktreeId, tabId: queued.change.open.tabId })
    }
  }
  return { raw: input.raw, saved }
}

/** Resolve only captured IDs at queue execution, including opens already queued at capture. */
export function capturedStructuredSessionSavedTabChanges(
  sessionId: string,
  targets: readonly Surface[],
  deps: {
    sessionOf: (worktreeId: string) => WorkspaceSessionState | null
    currentRaw: () => Surface | null
    eligible: () => boolean
  }
): () => QueuedChatTabChange[] {
  const eligible = () => {
    try {
      return deps.currentRaw() === null && deps.eligible()
    } catch {
      return false
    }
  }
  const byWorktree = new Map<string, Set<string>>()
  for (const target of targets) {
    const ids = byWorktree.get(target.worktreeId) ?? new Set<string>()
    ids.add(target.tabId)
    byWorktree.set(target.worktreeId, ids)
  }
  return () =>
    [...byWorktree].flatMap(([worktreeId, ids]) => {
      const tab = deps
        .sessionOf(worktreeId)
        ?.unifiedTabs?.[worktreeId]?.find(
          (candidate) => savedSessionId(candidate) === sessionId && ids.has(candidate.id)
        )
      return tab ? [{ worktreeId, change: { close: sessionId, tabId: tab.id }, eligible }] : []
    })
}

export function windowlessStructuredSessionTabSaveEligible(
  sessionId: string,
  tabId: string,
  session: WorkspaceSessionState | null,
  worktreeId: string
): boolean {
  const current = getStructuredAgentSessionHost()?.tabs.getSessionTabId(sessionId)
  if (isReopenedChatTabId(tabId)) {
    return current === tabId
  }
  if (current) {
    return !isReopenedChatTabId(current)
  }
  const saved = session?.unifiedTabs?.[worktreeId]?.find((tab) => savedSessionId(tab) === sessionId)
  return !saved || !isReopenedChatTabId(saved.id)
}

/** Renderer acceptance retires only the admitted raw identity; unknown journal state proves no durable hide. */
export async function closeMobileStructuredSessionPresentation(input: {
  tab: RuntimeMobileSessionAgentTab
  worktreeId: string
  reason?: RuntimeSessionTabCloseReason
  pinConfirmed?: boolean
  local: () => boolean
  rows: () => RuntimeMobileSessionTabsSnapshot['tabs'] | undefined
  notifier: Parameters<typeof closeRenderedStructuredSessionTab>[0]
  runtime: StructuredSessionSurfaceRuntime
}): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  const hostlessRaw =
    !host && (input.reason === undefined || input.reason === 'user') && input.local()
  const surface = captureInstalledStructuredSessionSurface(input.tab.sessionId, input.runtime)
  const rendererAccepted = await closeRenderedStructuredSessionTab(
    input.notifier,
    input.tab.id,
    input.worktreeId,
    input.pinConfirmed
  )
  if (!rendererAccepted && !input.pinConfirmed) {
    const current = input
      .rows()
      ?.find((row) => row.type === 'agent-session' && row.id === input.tab.id)
    if ((current ?? input.tab).isPinned) {
      throw new Error(SESSION_TAB_CLOSE_PINNED_ERROR)
    }
  }
  if (hostlessRaw) {
    if (!getStructuredAgentSessionHost() && input.local()) {
      const rows = input.rows()
      const current = rows?.find(
        (row) => row.type === 'agent-session' && row.sessionId === input.tab.sessionId
      )
      if (rows && (!current || current.id === input.tab.id)) {
        input.runtime.parts.chats.retireStructuredAgentSessionTabFromSnapshot(
          input.tab.sessionId,
          input.tab.id,
          input.worktreeId
        )
      }
    }
    return false
  }
  if (getStructuredAgentSessionHost() !== host) {
    return false
  }
  return host
    ? closeCapturedStructuredSession(
        host,
        input.tab.sessionId,
        structuredAgentSessionTabCloseCause(input.reason),
        surface,
        input.runtime
      )
    : false
}
