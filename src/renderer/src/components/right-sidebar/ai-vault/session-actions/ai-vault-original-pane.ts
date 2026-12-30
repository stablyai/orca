import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '@/store/types'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { agentPaneConversationForEntry } from '@/store/slices/agent-status/conversation/agent-pane-conversation'
import { resolveRuntimePaneTitleLeafId } from '../../../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getManagedOrcadSshTargetId,
  type ManagedOrcadEnvironmentSummary
} from '#shared/execution-host/managed-orcad-execution-host'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../../shared/workspace-layout/stable-pane-id'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode
} from '../../../../../../shared/workspace-layout/terminal-tab-types'

export type AiVaultOriginalPaneTarget = {
  paneKey: string
  worktreeId: string
  tabId: string
  leafId: string
}

export type OriginalPaneState = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'agentConversationsByPaneKey'
  | 'sleepingAgentSessionsByPaneKey'
  | 'tabsByWorktree'
  | 'terminalLayoutsByTabId'
> &
  Omit<WorktreeRuntimeOwnerState, 'runtimeEnvironments'> & {
    runtimeEnvironments?: readonly ManagedOrcadEnvironmentSummary[]
  }

function agentMatches(session: AiVaultSession, agent: string | undefined): boolean {
  return agent === session.agent
}

function providerSessionMatches(session: AiVaultSession, providerSessionId: string | undefined) {
  return providerSessionId === session.sessionId
}

function normalizeMatchText(value: string | null | undefined): string {
  return value?.trim().replace(/\s+/g, ' ').toLowerCase() ?? ''
}

function longEnoughForPrefixMatch(value: string): boolean {
  return value.length >= 24
}

function textMatchesSessionPrompt(sessionText: string, candidateText: string): boolean {
  if (!sessionText || !candidateText) {
    return false
  }
  if (sessionText === candidateText) {
    return true
  }
  return (
    longEnoughForPrefixMatch(sessionText) &&
    longEnoughForPrefixMatch(candidateText) &&
    (sessionText.startsWith(candidateText) || candidateText.startsWith(sessionText))
  )
}

function sessionPromptCandidates(session: AiVaultSession): string[] {
  const candidates = new Set<string>()
  const title = normalizeMatchText(session.title)
  if (title) {
    candidates.add(title)
  }
  for (const message of session.previewMessages) {
    if (message.role !== 'user') {
      continue
    }
    const text = normalizeMatchText(message.text)
    if (text) {
      candidates.add(text)
    }
  }
  return [...candidates]
}

function entryPromptCandidates(entry: {
  prompt?: string
  promptCandidates?: readonly string[]
  stateHistory?: readonly { prompt: string }[]
}): string[] {
  const candidates = new Set<string>(entry.promptCandidates ?? [])
  const prompt = normalizeMatchText(entry.prompt)
  if (prompt) {
    candidates.add(prompt)
  }
  for (const historyEntry of entry.stateHistory ?? []) {
    const text = normalizeMatchText(historyEntry.prompt)
    if (text) {
      candidates.add(text)
    }
  }
  return [...candidates]
}

export function promptsMatchSession(
  session: AiVaultSession,
  entry: Parameters<typeof entryPromptCandidates>[0]
): boolean {
  const sessionCandidates = sessionPromptCandidates(session)
  if (sessionCandidates.length === 0) {
    return false
  }
  const entryCandidates = entryPromptCandidates(entry)
  return sessionCandidates.some((sessionText) =>
    entryCandidates.some((entryText) => textMatchesSessionPrompt(sessionText, entryText))
  )
}

function layoutHasLeaf(node: TerminalPaneLayoutNode | null | undefined, leafId: string): boolean {
  if (!node) {
    return false
  }
  if (node.type === 'leaf') {
    return node.leafId === leafId
  }
  return layoutHasLeaf(node.first, leafId) || layoutHasLeaf(node.second, leafId)
}

function hasAvailableLeaf(layout: TerminalLayoutSnapshot | undefined, leafId: string): boolean {
  return layoutHasLeaf(layout?.root, leafId) || Boolean(layout?.ptyIdsByLeafId?.[leafId])
}

function getTabOwnerWorktreeId(
  state: OriginalPaneState,
  tabId: string,
  worktreeIdHint?: string
): string | null {
  if (
    worktreeIdHint &&
    (state.tabsByWorktree[worktreeIdHint] ?? []).some((tab) => tab.id === tabId)
  ) {
    return worktreeIdHint
  }
  for (const [worktreeId, tabs] of Object.entries(state.tabsByWorktree)) {
    if (tabs.some((tab) => tab.id === tabId)) {
      return worktreeId
    }
  }
  return null
}

export function resolveOriginalPaneTarget(args: {
  state: OriginalPaneState
  paneKey: string
  worktreeIdHint?: string
  tabIdHint?: string
}): AiVaultOriginalPaneTarget | null {
  const { state, paneKey, worktreeIdHint, tabIdHint } = args
  const stable = parsePaneKey(paneKey)
  if (stable) {
    if (tabIdHint && tabIdHint !== stable.tabId) {
      return null
    }
    const worktreeId = getTabOwnerWorktreeId(state, stable.tabId, worktreeIdHint)
    if (
      !worktreeId ||
      !hasAvailableLeaf(state.terminalLayoutsByTabId[stable.tabId], stable.leafId)
    ) {
      return null
    }
    return { paneKey, worktreeId, tabId: stable.tabId, leafId: stable.leafId }
  }

  const legacy = parseLegacyNumericPaneKey(paneKey)
  if (!legacy || (tabIdHint && tabIdHint !== legacy.tabId)) {
    return null
  }
  const worktreeId = getTabOwnerWorktreeId(state, legacy.tabId, worktreeIdHint)
  if (!worktreeId) {
    return null
  }
  const layout = state.terminalLayoutsByTabId[legacy.tabId]
  const leafId = resolveRuntimePaneTitleLeafId(layout, legacy.numericPaneId)
  if (!leafId || !hasAvailableLeaf(layout, leafId)) {
    return null
  }
  return { paneKey, worktreeId, tabId: legacy.tabId, leafId }
}

/** This computer lists its WSL distros' transcripts, and an SSH host's managed server lists that host's. */
function hostsShareTranscripts(
  state: OriginalPaneState,
  paneHostId: ExecutionHostId,
  sessionHostId: ExecutionHostId
): boolean {
  return (state.runtimeEnvironments ?? []).some((environment) => {
    const serverHostId = toRuntimeExecutionHostId(environment.id)
    if (serverHostId !== paneHostId && serverHostId !== sessionHostId) {
      return false
    }
    const otherHostId = serverHostId === paneHostId ? sessionHostId : paneHostId
    if (environment.orcadDeployment?.kind === 'wsl') {
      return otherHostId === LOCAL_EXECUTION_HOST_ID
    }
    const sshTargetId = getManagedOrcadSshTargetId(environment)
    return sshTargetId !== null && otherHostId === toSshExecutionHostId(sshTargetId)
  })
}

/** False only when the pane's workspace is known to be on a host that can't hold the row's transcript. */
export function isSessionHostWorkspace(
  state: OriginalPaneState,
  worktreeId: string,
  session: Pick<AiVaultSession, 'executionHostId'>
): boolean {
  // Two hosts can publish one workspace id; the selected copy doesn't say where the pane runs.
  const unselected = { ...state, activeWorkspaceExecutionHostId: null }
  const paneHostId = getKnownExecutionHostIdForWorktree(unselected, worktreeId)
  return (
    paneHostId === null ||
    paneHostId === UNRESOLVED_OWNER_HOST_ID ||
    paneHostId === session.executionHostId ||
    hostsShareTranscripts(state, paneHostId, session.executionHostId)
  )
}

/** The pane a hint names, unless it is on another host: two hosts can hold one session id. */
export function resolveSessionPaneTarget(
  session: Pick<AiVaultSession, 'executionHostId'>,
  args: Parameters<typeof resolveOriginalPaneTarget>[0]
): AiVaultOriginalPaneTarget | null {
  const target = resolveOriginalPaneTarget(args)
  return target && isSessionHostWorkspace(args.state, target.worktreeId, session) ? target : null
}

export function findOriginalAiVaultSessionPane(
  state: OriginalPaneState,
  session: AiVaultSession
): AiVaultOriginalPaneTarget | null {
  const promptMatchedTargets: AiVaultOriginalPaneTarget[] = []

  for (const entry of Array.from(state.agentStatusByPaneKey.values())) {
    if (
      agentMatches(session, entry.agentType) &&
      providerSessionMatches(session, entry.providerSession?.id)
    ) {
      const target = resolveSessionPaneTarget(session, {
        state,
        paneKey: entry.paneKey,
        worktreeIdHint: entry.worktreeId,
        tabIdHint: entry.tabId
      })
      if (target) {
        return target
      }
    }
    if (
      agentMatches(session, entry.agentType) &&
      entry.providerSession === undefined &&
      promptsMatchSession(session, entry)
    ) {
      const target = resolveSessionPaneTarget(session, {
        state,
        paneKey: entry.paneKey,
        worktreeIdHint: entry.worktreeId,
        tabIdHint: entry.tabId
      })
      if (target) {
        promptMatchedTargets.push(target)
      }
    }
  }

  for (const conversation of Object.values(state.agentConversationsByPaneKey)) {
    if (
      state.agentStatusByPaneKey.get(conversation.paneKey) ||
      !agentMatches(session, conversation.agent) ||
      !agentPaneConversationForEntry(state, { ...conversation, agentType: conversation.agent })
    ) {
      continue
    }
    const target = resolveSessionPaneTarget(session, {
      state,
      paneKey: conversation.paneKey,
      worktreeIdHint: conversation.worktreeId
    })
    if (!target) {
      continue
    }
    if (providerSessionMatches(session, conversation.providerSession?.id)) {
      return target
    }
    if (!conversation.providerSession && promptsMatchSession(session, conversation)) {
      promptMatchedTargets.push(target)
    }
  }

  for (const record of Object.values(state.sleepingAgentSessionsByPaneKey)) {
    if (
      agentMatches(session, record.agent) &&
      providerSessionMatches(session, record.providerSession?.id)
    ) {
      const target = resolveSessionPaneTarget(session, {
        state,
        paneKey: record.paneKey,
        worktreeIdHint: record.worktreeId,
        tabIdHint: record.tabId
      })
      if (target) {
        return target
      }
    }
  }

  return promptMatchedTargets.length === 1 ? promptMatchedTargets[0] : null
}
