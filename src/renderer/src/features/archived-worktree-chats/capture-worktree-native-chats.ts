import { isAiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildArchivedWorktreeChatId } from '../../../../shared/archived-worktree-chats/archived-worktree-chat-serialization'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatFallbackPreview
} from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { Worktree } from '../../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'

const MAX_TITLE_CHARS = 120
const MAX_PREVIEW_CHARS = 1200

type CaptureState = Pick<AppState, 'unifiedTabsByWorktree' | 'agentStatusByPaneKey'>

function trimTo(value: string | null | undefined, maxChars: number): string | null {
  if (!value) {
    return null
  }
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized) {
    return null
  }
  return normalized.length > maxChars ? `${normalized.slice(0, maxChars - 1)}…` : normalized
}

function isSubstantiveNativeChat(tab: Tab, status: AgentStatusEntry | undefined): boolean {
  if (status?.providerSession?.id?.trim()) {
    return true
  }
  if (status?.prompt?.trim()) {
    return true
  }
  if (status?.lastCompletedAssistantMessage?.trim() || status?.lastAssistantMessage?.trim()) {
    return true
  }
  if (tab.aiVaultTitle?.title?.trim()) {
    return true
  }
  if (tab.generatedLabel?.trim()) {
    return true
  }
  if (
    status?.stateHistory.some(
      (entry) => entry.state === 'working' || entry.state === 'done' || entry.state === 'waiting'
    )
  ) {
    return true
  }
  return false
}

function resolveTabTitle(
  tab: Tab,
  status: AgentStatusEntry | undefined,
  agent: string,
  originBranch: string | null
): string {
  const candidates = [
    tab.customLabel,
    tab.aiVaultTitle?.title,
    tab.generatedLabel,
    trimTo(status?.prompt, MAX_TITLE_CHARS),
    tab.label
  ]
  for (const candidate of candidates) {
    const trimmed = trimTo(candidate, MAX_TITLE_CHARS)
    if (trimmed) {
      return trimmed
    }
  }
  return originBranch ? `${agent} · ${originBranch}` : `${agent} chat`
}

function buildFallbackPreview(
  status: AgentStatusEntry | undefined
): ArchivedWorktreeChatFallbackPreview | undefined {
  const firstUserPrompt = status?.prompt?.trim()
    ? status.prompt.trim().slice(0, MAX_PREVIEW_CHARS)
    : undefined
  const rawAssistant =
    status?.lastCompletedAssistantMessage?.trim() ||
    (!status?.lastAssistantMessageIsToolOutput ? status?.lastAssistantMessage?.trim() : undefined)
  const lastAssistantExcerpt = rawAssistant ? rawAssistant.slice(0, MAX_PREVIEW_CHARS) : undefined
  if (!firstUserPrompt && !lastAssistantExcerpt) {
    return undefined
  }
  return {
    ...(firstUserPrompt ? { firstUserPrompt } : {}),
    ...(lastAssistantExcerpt ? { lastAssistantExcerpt } : {})
  }
}

function matchesHost(tab: Tab, expectedHostId: ExecutionHostId): boolean {
  if (!tab.executionHostId) {
    return true
  }
  const normalizedTabHost = normalizeExecutionHostId(tab.executionHostId) ?? LOCAL_EXECUTION_HOST_ID
  return normalizedTabHost === expectedHostId
}

export function captureWorktreeNativeChatsForArchive(
  state: CaptureState,
  worktree:
    | Pick<Worktree, 'id' | 'repoId' | 'displayName' | 'branch' | 'path' | 'hostId'>
    | null
    | undefined,
  executionHostId: ExecutionHostId | undefined,
  now = Date.now()
): ArchivedWorktreeChatEntry[] {
  if (!worktree) {
    return []
  }
  const resolvedHostId =
    normalizeExecutionHostId(executionHostId ?? worktree.hostId ?? null) ?? LOCAL_EXECUTION_HOST_ID
  const repoId = worktree.repoId || getRepoIdFromWorktreeId(worktree.id)
  const tabs = state.unifiedTabsByWorktree[worktree.id] ?? []
  const captured: ArchivedWorktreeChatEntry[] = []

  for (const tab of tabs) {
    if (tab.contentType !== 'agent-session' || !matchesHost(tab, resolvedHostId)) {
      continue
    }
    const status = state.agentStatusByPaneKey.get(chatPaneKey(tab.entityId))
    if (!isSubstantiveNativeChat(tab, status)) {
      continue
    }
    const rawAgent = tab.agentSessionAgent ?? status?.agentType
    if (!isAiVaultAgent(rawAgent)) {
      continue
    }
    const providerSessionId = status?.providerSession?.id?.trim() || null
    const orcaJournalSessionId = tab.entityId?.trim() || null
    const transcriptFilePath = status?.providerSession?.transcriptPath?.trim() || null
    const originBranch = worktree.branch?.trim() || null
    const title = resolveTabTitle(tab, status, rawAgent, originBranch)
    const fallbackPreview = buildFallbackPreview(status)
    const lastActivityAt =
      status?.updatedAt ?? status?.firstStateStartedAt ?? tab.lastFocusedAt ?? tab.createdAt ?? null

    captured.push({
      id: buildArchivedWorktreeChatId({
        executionHostId: resolvedHostId,
        agent: rawAgent,
        providerSessionId,
        orcaJournalSessionId,
        tabId: tab.id
      }),
      repoId,
      executionHostId: resolvedHostId,
      agent: rawAgent,
      providerSessionId,
      orcaJournalSessionId,
      transcriptFilePath,
      title,
      originWorktreeName: worktree.displayName || originBranch || worktree.id,
      originBranch,
      originPath: worktree.path || null,
      archivedAt: now,
      lastActivityAt,
      ...(fallbackPreview ? { fallbackPreview } : {})
    })
  }

  return captured
}

export function countArchivableNativeChatsForWorktrees(
  state: CaptureState,
  worktrees: readonly Pick<
    Worktree,
    'id' | 'repoId' | 'displayName' | 'branch' | 'path' | 'hostId'
  >[]
): number {
  const seenIds = new Set<string>()
  for (const worktree of worktrees) {
    const entries = captureWorktreeNativeChatsForArchive(state, worktree, worktree.hostId)
    for (const entry of entries) {
      seenIds.add(entry.id)
    }
  }
  return seenIds.size
}
