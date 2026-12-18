import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { locateTerminalTab } from '@/store/terminals/ownership/terminal-tab-location'
import { createTerminalPtyOwnershipIndex } from '@/store/terminals/retirement/terminal-pty-ownership-index'
import {
  buildTerminalTabRetirementPlan,
  classifyTerminalRetirementPtyForWorktree
} from '@/store/terminals/retirement/terminal-tab-retirement'
import type { AiVaultDeleteSessionResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { AiVaultOriginalPaneTarget } from './ai-vault-original-pane'
import {
  aiVaultTerminalTabHost,
  findAllOriginalAiVaultSessionPanes,
  legacySessionTabHost,
  type OpenTabLookupState
} from './ai-vault-original-pane-tabs'
import { captureAiVaultSessionHost } from './ai-vault-session-deletability'
import {
  closeUnmountedTerminalSplitPane,
  collectTerminalTabLeafIds
} from './ai-vault-unmounted-split-close'

export type AiVaultSessionOpenTabs = {
  agentSessionTabIds: string[]
  terminalTabIds: string[]
  terminalPanes: AiVaultOriginalPaneTarget[]
}

/** Every open tab or split pane that shows this session: its structured chat, sole-pane tabs, or specific split leaves. */
export function findAiVaultSessionOpenTabs(
  state: OpenTabLookupState,
  session: AiVaultSession
): AiVaultSessionOpenTabs {
  const agentSessionTabIds = new Set<string>()
  const structured = session.structuredSession
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      if (
        tab.contentType === 'agent-session' &&
        (tab.entityId === session.sessionId ||
          (structured?.workspaceId === worktreeId && tab.entityId === structured.sessionId)) &&
        structuredAgentSessionOwnerForTab(state, tab) === session.executionHostId &&
        (tab.executionHostId || legacySessionTabHost(state, worktreeId) === session.executionHostId)
      ) {
        agentSessionTabIds.add(tab.id)
      }
    }
  }
  // Only a pane that reported this provider session is closed; a prompt match is a guess.
  const matchedPanes = findAllOriginalAiVaultSessionPanes(state, session)
  const panesByTabId = new Map<string, AiVaultOriginalPaneTarget[]>()
  for (const pane of matchedPanes) {
    const existing = panesByTabId.get(pane.tabId)
    if (existing) {
      existing.push(pane)
    } else {
      panesByTabId.set(pane.tabId, [pane])
    }
  }
  const terminalTabIds: string[] = []
  const terminalPanes: AiVaultOriginalPaneTarget[] = []
  for (const [tabId, panes] of panesByTabId) {
    const tabLeafIds = collectTerminalTabLeafIds(state.terminalLayoutsByTabId[tabId])
    const matchedLeafIds = new Set(panes.map((pane) => pane.leafId))
    const hasUnrelatedPane = [...tabLeafIds].some((leafId) => !matchedLeafIds.has(leafId))
    if (hasUnrelatedPane) {
      terminalPanes.push(...panes)
    } else {
      terminalTabIds.push(tabId)
    }
  }
  return {
    agentSessionTabIds: [...agentSessionTabIds],
    terminalTabIds,
    terminalPanes
  }
}

// A tab close also retires reconnect and relay PTYs which may not appear in the layout.
function canRetireSessionPty(
  state: AppState,
  session: AiVaultSession,
  worktreeId: string,
  ptyId: string
): boolean {
  const host = getPtyExecutionHost(ptyId)
  if (host === 'foreign') {
    const owner = resolveTerminalPtyOwner(state, worktreeId, 'spawn')
    return (
      owner.kind === 'runtime' &&
      toRuntimeExecutionHostId(owner.environmentId) === session.executionHostId
    )
  }
  if (host) {
    return host === session.executionHostId
  }
  // A wake hint on a server can look like the ID of an unrelated local terminal.
  return (
    session.executionHostId === LOCAL_EXECUTION_HOST_ID ||
    classifyTerminalRetirementPtyForWorktree(state, ptyId, worktreeId).kind === 'unroutable'
  )
}

/** Close every open tab or split pane holding this session (locally and on remote hosts). Returns count closed. */
export function closeAiVaultSessionTabs(
  session: AiVaultSession,
  host = captureAiVaultSessionHost(session)
): number {
  if (!host.isCurrent()) {
    return 0
  }
  const state = useAppStore.getState()
  const { agentSessionTabIds, terminalTabIds, terminalPanes } = findAiVaultSessionOpenTabs(
    state,
    session
  )
  for (const tabId of agentSessionTabIds) {
    state.closeUnifiedTab(tabId)
  }
  // A tab close can go to a different server from the PTYs it retires.
  const { environmentId } = host
  let closedTabs = 0
  for (const tabId of terminalTabIds) {
    const current = useAppStore.getState()
    const row = locateTerminalTab(current.tabsByWorktree, tabId)
    if (!row) {
      continue
    }
    const tabHost = aiVaultTerminalTabHost(current, row.worktreeId, tabId)
    const plan = buildTerminalTabRetirementPlan(current, tabId)
    if (plan.worktreeId !== row.worktreeId || (tabHost && tabHost !== session.executionHostId)) {
      continue
    }
    const canRetire = (id: string): boolean =>
      canRetireSessionPty(current, session, row.worktreeId, id)
    closeTerminalTab(tabId, {
      reason: 'user',
      force: true,
      skipRunningProcessConfirm: true,
      precomputedRetirementPlan: { ...plan, allowedLegacyRelayHost: session.executionHostId },
      beforeClose: (destination, remoteCloseOwnedByHost) =>
        host.isCurrent() &&
        destination === environmentId &&
        plan.localOrSshPtyIds.every(canRetire) &&
        (remoteCloseOwnedByHost || plan.runtimeTerminals.every(({ ptyId }) => canRetire(ptyId))),
      onClosed: () => {
        closedTabs++
      }
    })
  }
  let closedPanes = 0
  const unmountedPanes = new Map<AiVaultOriginalPaneTarget, () => boolean>()
  for (const pane of terminalPanes) {
    const { tabId, leafId, worktreeId } = pane
    const ptyId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]
    function canClose(workspace: string, bound: string | null): boolean {
      const current = useAppStore.getState()
      const tabHost =
        aiVaultTerminalTabHost(current, worktreeId, tabId) ??
        legacySessionTabHost(current, worktreeId)
      // A matching process cannot authorize a layout change on another host.
      return (
        host.isCurrent() &&
        workspace === worktreeId &&
        runtimeEnvironmentIdUnlessTwin(current, worktreeId) === environmentId &&
        tabHost === session.executionHostId &&
        (!bound || bound === ptyId) &&
        current.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId] === ptyId &&
        (!ptyId || canRetireSessionPty(current, session, worktreeId, ptyId)) &&
        (current === state ||
          findAllOriginalAiVaultSessionPanes(current, session).some(
            (target) =>
              target.tabId === tabId && target.leafId === leafId && target.worktreeId === worktreeId
          ))
      )
    }
    if (!canClose(worktreeId, null)) {
      continue
    }
    const mounted = closeMountedTerminalLeaf(tabId, leafId, canClose)
    if (mounted === undefined) {
      unmountedPanes.set(pane, () => canClose(worktreeId, null))
    } else if (mounted) {
      closedPanes++
    }
  }
  if (unmountedPanes.size > 0) {
    const ownershipIndex = createTerminalPtyOwnershipIndex(useAppStore.getState())
    for (const [pane, canClose] of unmountedPanes) {
      if (canClose() && closeUnmountedTerminalSplitPane(pane, ownershipIndex)) {
        closedPanes++
      }
    }
  }
  return agentSessionTabIds.length + closedTabs + closedPanes
}

export function captureAiVaultSessionDelete(session: AiVaultSession) {
  const host = captureAiVaultSessionHost(session)
  return {
    environmentId: host.environmentId,
    pairingRevision: host.pairingRevision,
    closeTabs: () => closeAiVaultSessionTabs(session, host)
  }
}

const IN_USE_RETRY_DELAY_MS = 500
const IN_USE_RETRY_ATTEMPTS = 10

function defaultWaitForRelease(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, IN_USE_RETRY_DELAY_MS))
}

/** Attempt delete first so failed/unsupported deletes keep live surfaces intact; close matching surfaces on session-in-use or after success. */
export async function executeAiVaultSessionDeleteWithTabClose(args: {
  session: AiVaultSession
  requestDelete: () => Promise<AiVaultDeleteSessionResult>
  closeTabs?: (session: AiVaultSession) => number
  waitForRelease?: () => Promise<void>
  maxRetries?: number
}): Promise<AiVaultDeleteSessionResult> {
  const closeTabs = args.closeTabs ?? captureAiVaultSessionDelete(args.session).closeTabs
  const waitForRelease = args.waitForRelease ?? defaultWaitForRelease
  const maxRetries = args.maxRetries ?? IN_USE_RETRY_ATTEMPTS

  let result = await args.requestDelete()
  let closedAny = false
  for (
    let attempt = 0;
    attempt < maxRetries && result.outcome === 'rejected' && result.reason === 'session-in-use';
    attempt++
  ) {
    if (closeTabs(args.session) > 0) {
      closedAny = true
    } else if (!closedAny) {
      // No open Orca surface owns this session, so retrying cannot release an external lock.
      break
    }
    await waitForRelease()
    result = await args.requestDelete()
  }
  if (result.outcome === 'deleted') {
    closeTabs(args.session)
  }
  return result
}
