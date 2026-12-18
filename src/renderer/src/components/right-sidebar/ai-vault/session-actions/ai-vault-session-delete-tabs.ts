import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  getRuntimeEnvironmentRevision,
  isRuntimeEnvironmentContinuationPending,
  resolveContinuedRuntimeEnvironmentRevision,
  runtimeEnvironmentLifetime
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { locateTerminalTab } from '@/store/terminals/ownership/terminal-tab-location'
import { createTerminalPtyOwnershipIndex } from '@/store/terminals/retirement/terminal-pty-ownership-index'
import {
  classifyTerminalRetirementPtyForWorktree,
  collectPtyIdsForTab
} from '@/store/terminals/retirement/terminal-tab-retirement'
import type { AiVaultDeleteSessionResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { pairingEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { getPtyExecutionHost } from '../../../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { AiVaultOriginalPaneTarget } from './ai-vault-original-pane'
import {
  findAllOriginalAiVaultSessionPanes,
  legacySessionTabHost,
  type OpenTabLookupState
} from './ai-vault-original-pane-tabs'
import {
  aiVaultSessionDeleteTarget,
  aiVaultSessionRuntimeEnvironmentId
} from './ai-vault-session-deletability'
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
export function closeAiVaultSessionTabs(session: AiVaultSession): number {
  const state = useAppStore.getState()
  const { agentSessionTabIds, terminalTabIds, terminalPanes } = findAiVaultSessionOpenTabs(
    state,
    session
  )
  for (const tabId of agentSessionTabIds) {
    state.closeUnifiedTab(tabId)
  }
  // A tab close can go to a different server from the PTYs it retires.
  const environmentId = aiVaultSessionRuntimeEnvironmentId(session)
  let closedTabs = 0
  for (const tabId of terminalTabIds) {
    const current = useAppStore.getState()
    const row = locateTerminalTab(current.tabsByWorktree, tabId)
    if (
      !row ||
      !collectPtyIdsForTab(current, tabId, row.tab.ptyId).every((id) =>
        canRetireSessionPty(current, session, row.worktreeId, id)
      )
    ) {
      continue
    }
    closeTerminalTab(tabId, {
      reason: 'user',
      force: true,
      skipRunningProcessConfirm: true,
      beforeClose: (destination) => destination === environmentId,
      onClosed: () => {
        closedTabs++
      }
    })
  }
  let closedPanes = 0
  const unmountedPanes: AiVaultOriginalPaneTarget[] = []
  for (const pane of terminalPanes) {
    const ptyId = state.terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
    if (ptyId && !canRetireSessionPty(state, session, pane.worktreeId, ptyId)) {
      continue
    }
    if (closeMountedTerminalLeaf(pane.tabId, pane.leafId)) {
      closedPanes += 1
    } else {
      unmountedPanes.push(pane)
    }
  }
  if (unmountedPanes.length > 0) {
    const ownershipIndex = createTerminalPtyOwnershipIndex(useAppStore.getState())
    for (const pane of unmountedPanes) {
      if (closeUnmountedTerminalSplitPane(pane, ownershipIndex)) {
        closedPanes += 1
      }
    }
  }
  return agentSessionTabIds.length + closedTabs + closedPanes
}

// The confirmation and delete response can outlive the machine that owns the tabs.
export function captureAiVaultSessionDelete(session: AiVaultSession) {
  const target = aiVaultSessionDeleteTarget(session)
  const { environmentId, pairingRevision } = target
  const id = environmentId && pairingEnvironmentId(environmentId)
  const retirement = id ? runtimeEnvironmentLifetime(id).signal : undefined

  function closeTabs(): number {
    if (id) {
      const expected =
        pairingRevision === undefined
          ? undefined
          : resolveContinuedRuntimeEnvironmentRevision(id, pairingRevision)
      if (
        retirement?.aborted ||
        isRuntimeEnvironmentContinuationPending(id, expected) ||
        getRuntimeEnvironmentRevision(id) !== expected
      ) {
        return 0
      }
    }
    return closeAiVaultSessionTabs(session)
  }
  return { ...target, closeTabs }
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
