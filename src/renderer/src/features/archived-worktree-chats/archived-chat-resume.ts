import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { translate } from '@/i18n/i18n'
import {
  adoptsCliConversations,
  type CliConversationRowAgent
} from '../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  ArchivedWorktreeChatEntry,
  ArchivedWorktreeChatMessage,
  ArchivedWorktreeChatResumePreparationResult,
  ArchivedWorktreeChatResumeTargetMode
} from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { suggestCreatureNameForPaths } from '../../../../shared/worktree/naming/worktree-name-suggestion'
import { resumeAiVaultSessionInNewChat } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch'
import { useArchivedWorktreeChatsStore } from './archived-worktree-chats-store'
import { launchArchivedChatContextFallback } from './archived-chat-context-fallback'

export type ArchivedChatTargetAvailability = {
  readonly canUseNewWorktree: boolean
  readonly canUsePrimaryWorktree: boolean
  readonly canUseCurrentWorktree: boolean
  readonly currentWorktreeDisabledReason?: string
  readonly primaryWorktreeDisabledReason?: string
}

function worktreeHostId(worktree: Pick<Worktree, 'hostId'>): string {
  return normalizeExecutionHostId(worktree.hostId ?? null) ?? LOCAL_EXECUTION_HOST_ID
}

function listProjectWorktreesOnHost(entry: ArchivedWorktreeChatEntry): Worktree[] {
  const state = useAppStore.getState()
  const worktrees = selectWorktreesByRepo(state)[entry.repoId] ?? []
  return worktrees.filter((worktree) => worktreeHostId(worktree) === entry.executionHostId)
}

export function resolvePrimaryWorktreeForArchivedChat(
  entry: ArchivedWorktreeChatEntry
): Worktree | null {
  const worktrees = listProjectWorktreesOnHost(entry)
  return worktrees.find((worktree) => worktree.isMainWorktree) ?? worktrees[0] ?? null
}

export function resolveCurrentWorktreeForArchivedChat(
  entry: ArchivedWorktreeChatEntry
): Worktree | null {
  const state = useAppStore.getState()
  if (!state.activeWorktreeId) {
    return null
  }
  const activeHost =
    normalizeExecutionHostId(state.activeWorkspaceExecutionHostId ?? null) ??
    LOCAL_EXECUTION_HOST_ID
  if (activeHost !== entry.executionHostId) {
    return null
  }
  const worktrees = listProjectWorktreesOnHost(entry)
  return worktrees.find((worktree) => worktree.id === state.activeWorktreeId) ?? null
}

export function getArchivedChatTargetAvailability(
  entry: ArchivedWorktreeChatEntry
): ArchivedChatTargetAvailability {
  const state = useAppStore.getState()
  const repoExists = state.repos.some((repo) => repo.id === entry.repoId)
  const primaryWorktree = resolvePrimaryWorktreeForArchivedChat(entry)
  const currentWorktree = resolveCurrentWorktreeForArchivedChat(entry)

  let currentWorktreeDisabledReason: string | undefined
  if (!currentWorktree) {
    if (!state.activeWorktreeId) {
      currentWorktreeDisabledReason = translate(
        'archivedWorktreeChats.resume.currentDisabledNoActive',
        'No active worktree selected'
      )
    } else {
      const activeHost =
        normalizeExecutionHostId(state.activeWorkspaceExecutionHostId ?? null) ??
        LOCAL_EXECUTION_HOST_ID
      currentWorktreeDisabledReason =
        activeHost !== entry.executionHostId
          ? translate(
              'archivedWorktreeChats.resume.currentDisabledHostMismatch',
              'Active worktree is on a different host'
            )
          : translate(
              'archivedWorktreeChats.resume.currentDisabledProjectMismatch',
              'Active worktree belongs to another project'
            )
    }
  }

  return {
    canUseNewWorktree: repoExists,
    canUsePrimaryWorktree: primaryWorktree !== null,
    canUseCurrentWorktree: currentWorktree !== null,
    ...(currentWorktreeDisabledReason ? { currentWorktreeDisabledReason } : {}),
    ...(!primaryWorktree
      ? {
          primaryWorktreeDisabledReason: translate(
            'archivedWorktreeChats.resume.primaryDisabledMissing',
            'Primary workspace is unavailable on this host'
          )
        }
      : {})
  }
}

export function toAiVaultSessionForArchivedChat(
  entry: ArchivedWorktreeChatEntry,
  overrides?: {
    sessionId?: string
    filePath?: string
    cwd?: string | null
  }
): AiVaultSession {
  const modifiedIso = new Date(entry.lastActivityAt ?? entry.archivedAt).toISOString()
  const sessionId =
    overrides?.sessionId ?? entry.providerSessionId ?? entry.orcaJournalSessionId ?? entry.id
  return {
    id: entry.id,
    executionHostId: entry.executionHostId,
    agent: entry.agent,
    sessionId,
    title: entry.title,
    cwd: overrides?.cwd !== undefined ? overrides.cwd : entry.originPath,
    branch: entry.originBranch,
    model: null,
    filePath: overrides?.filePath ?? entry.transcriptFilePath ?? '',
    codexHome: null,
    createdAt: modifiedIso,
    updatedAt: modifiedIso,
    modifiedAt: modifiedIso,
    messageCount: entry.fallbackPreview?.messageCount ?? 0,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

async function resolveOrCreateTargetWorktree(
  entry: ArchivedWorktreeChatEntry,
  mode: ArchivedWorktreeChatResumeTargetMode
): Promise<Worktree | null> {
  if (mode === 'primary-worktree') {
    const primary = resolvePrimaryWorktreeForArchivedChat(entry)
    if (!primary) {
      toast.error(
        translate(
          'archivedWorktreeChats.resume.primaryUnavailable',
          'Primary workspace is not available on this host.'
        )
      )
    }
    return primary
  }

  if (mode === 'current-worktree') {
    const current = resolveCurrentWorktreeForArchivedChat(entry)
    if (!current) {
      toast.error(
        translate(
          'archivedWorktreeChats.resume.currentUnavailable',
          'Select an active worktree in the same project and host first.'
        )
      )
    }
    return current
  }

  // Default: create a new worktree using Orca's default naming rules.
  const state = useAppStore.getState()
  const existingPaths = listProjectWorktreesOnHost(entry).map((worktree) => worktree.path)
  const suggestedName = suggestCreatureNameForPaths(existingPaths)
  const created = await state.createWorktree(
    entry.repoId,
    suggestedName,
    undefined,
    'inherit',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    entry.agent,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { executionHostId: entry.executionHostId }
  )
  if (!created?.worktree) {
    toast.error(
      translate(
        'archivedWorktreeChats.resume.createWorktreeFailed',
        'Could not create a new worktree for continuing this chat.'
      )
    )
    return null
  }
  return created.worktree
}

async function prepareResumeStrategy(
  entry: ArchivedWorktreeChatEntry,
  targetWorktree: Worktree
): Promise<ArchivedWorktreeChatResumePreparationResult> {
  const bridge = window.api?.archivedWorktreeChats
  if (bridge?.prepareCrossDirectoryResume) {
    try {
      return await bridge.prepareCrossDirectoryResume({
        executionHostId: entry.executionHostId,
        agent: entry.agent,
        providerSessionId: entry.providerSessionId,
        transcriptFilePath: entry.transcriptFilePath,
        originPath: entry.originPath,
        targetPath: targetWorktree.path
      })
    } catch {
      return { strategy: 'context-fallback', reason: 'bridge-error' }
    }
  }
  if (adoptsCliConversations(entry.agent) && entry.providerSessionId) {
    return {
      strategy: 'native',
      sessionId: entry.providerSessionId,
      filePath: entry.transcriptFilePath ?? ''
    }
  }
  return { strategy: 'context-fallback', reason: 'bridge-unavailable' }
}

export async function continueArchivedWorktreeChat(
  entry: ArchivedWorktreeChatEntry,
  mode: ArchivedWorktreeChatResumeTargetMode,
  options?: { preloadedMessages?: readonly ArchivedWorktreeChatMessage[] }
): Promise<boolean> {
  const targetWorktree = await resolveOrCreateTargetWorktree(entry, mode)
  if (!targetWorktree) {
    return false
  }

  const finishSuccess = (): true => {
    useArchivedWorktreeChatsStore.getState().markResumed(entry.id)
    useArchivedWorktreeChatsStore.getState().closePreview()
    return true
  }

  const prepared = await prepareResumeStrategy(entry, targetWorktree)
  if (prepared.strategy === 'context-fallback' || !adoptsCliConversations(entry.agent)) {
    const ok = await launchArchivedChatContextFallback({
      entry,
      targetWorktree,
      preloadedMessages: options?.preloadedMessages
    })
    return ok ? finishSuccess() : false
  }

  const rowAgent: CliConversationRowAgent = entry.agent
  const session = toAiVaultSessionForArchivedChat(entry, {
    sessionId: prepared.sessionId,
    filePath: prepared.filePath,
    cwd: prepared.strategy === 'remapped' ? targetWorktree.path : entry.originPath
  })
  const requestId = `archived-chat-resume:${entry.id}:${Date.now()}`

  try {
    await resumeAiVaultSessionInNewChat(session, rowAgent, targetWorktree.id, requestId)
    return finishSuccess()
  } catch {
    // Tier 3 automatic graceful downgrade if native/remapped launch throws.
    const ok = await launchArchivedChatContextFallback({
      entry,
      targetWorktree,
      preloadedMessages: options?.preloadedMessages
    })
    return ok ? finishSuccess() : false
  }
}
