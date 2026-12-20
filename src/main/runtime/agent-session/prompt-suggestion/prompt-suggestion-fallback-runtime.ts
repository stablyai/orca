import type {
  AgentSessionPromptSuggestion,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { nativeChatUsesPromptSuggestionFallback } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  renderPromptSuggestionPrompt,
  sanitizeGeneratedPromptSuggestion,
  type PromptSuggestionContext
} from '../../../../shared/source-control/ai/generation/prompt-suggestion-generation'
import { normalizeSourceControlActionRecipe } from '../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { normalizeSourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { resolveSourceControlActionRecipe } from '../../../../shared/source-control/ai/source-control-ai-operation-policy'
import type { ResolvedSourceControlAiGenerationParams } from '../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { resolveGenerationTarget } from '../../../agent-hooks/first-work/first-work-generation-target'
import type { CommitMessageAgentEnvironmentResolvers } from '../../../text-generation/execution/commit-message-agent-environment'
import { generatePromptSuggestion } from '../../../text-generation/requests/prompt-suggestion-generation-request'

import type { CommitMessageGenerationTarget } from '../../../text-generation/source-control-text-generation-types'
import {
  HISTORY_SAVING_CHAT_AGENTS,
  NATIVE_PROMPT_SUGGESTION_AGENTS
} from './prompt-suggestion-fallback-agents'

export type PromptSuggestionFallbackDeps = {
  getSettings: () => Partial<
    Pick<
      GlobalSettings,
      | 'nativeChatPromptSuggestions'
      | 'nativeChatPromptSuggestionsFallback'
      | 'defaultTuiAgent'
      | 'disabledTuiAgents'
      | 'agentCmdOverrides'
      | 'commitMessageAi'
      | 'sourceControlAi'
    >
  >
  getRecord: (
    sessionId: string
  ) => Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'accountHome'> | undefined
  isBotHome?: (workspaceId: string) => boolean
  isWanted: (sessionId: string) => boolean
  publish: (sessionId: string, suggestion: AgentSessionPromptSuggestion | null) => void
  resolveWorkspace: (
    workspaceId: string
  ) => Promise<{ path: string; executionHostId: ExecutionHostId }>
  resolveTarget: (
    workspace: { worktreeId: string; cwd: string },
    agentId: TuiAgent | 'custom'
  ) => Promise<CommitMessageGenerationTarget | null>
  generateWithAdapter: (input: {
    agent: AgentSessionRecord['provider']
    accountHome: AgentSessionAccountHome
    prompt: string
    shouldExecute?: () => boolean
  }) => Promise<string | null>
  generateWithTextAgent: (input: {
    context: PromptSuggestionContext
    params: ResolvedSourceControlAiGenerationParams
    target: CommitMessageGenerationTarget
    shouldExecute?: () => boolean
  }) => Promise<string | null | { suggestion: string | null; canceled?: boolean }>
  onWarn?: (message: string, context: Record<string, unknown>) => void
}

export function createPromptSuggestionFallbackController(deps: PromptSuggestionFallbackDeps) {
  const tokenBySession = new Map<string, number>()
  const turnSequenceBySession = new Map<string, number>()
  const completedTurnBySession = new Map<string, string>()
  const inFlightTurnBySession = new Map<string, string>()
  const unreadSummaryBySession = new Map<string, AgentSessionStatusSummary>()

  const bumpToken = (sessionId: string): number => {
    const next = (tokenBySession.get(sessionId) ?? 0) + 1
    tokenBySession.set(sessionId, next)
    inFlightTurnBySession.delete(sessionId)
    return next
  }

  const observeStatus = async (summary: AgentSessionStatusSummary): Promise<void> => {
    const { sessionId } = summary
    if (summary.status !== 'idle') {
      bumpToken(sessionId)
      turnSequenceBySession.set(sessionId, (turnSequenceBySession.get(sessionId) ?? 0) + 1)
      completedTurnBySession.delete(sessionId)
      unreadSummaryBySession.delete(sessionId)
      return
    }
    if (
      NATIVE_PROMPT_SUGGESTION_AGENTS.has(summary.agent) ||
      summary.turnOutcome !== 'success' ||
      !nativeChatUsesPromptSuggestionFallback(deps.getSettings()) ||
      deps.isBotHome?.(summary.workspaceId)
    ) {
      return
    }
    const lastUserPrompt = summary.latestPrompt.trim()
    const lastAssistantMessage = summary.lastAssistantMessage?.trim() ?? ''
    if (!lastUserPrompt || !lastAssistantMessage) {
      return
    }
    if (!deps.isWanted(sessionId)) {
      unreadSummaryBySession.set(sessionId, summary)
      return
    }
    unreadSummaryBySession.delete(sessionId)
    const turnSeq = turnSequenceBySession.get(sessionId) ?? 0
    const turnKey = `${turnSeq}\0${lastUserPrompt}\0${lastAssistantMessage}`
    if (
      completedTurnBySession.get(sessionId) === turnKey ||
      inFlightTurnBySession.get(sessionId) === turnKey
    ) {
      return
    }
    const record = deps.getRecord(sessionId)
    if (!record) {
      return
    }
    const token = bumpToken(sessionId)
    inFlightTurnBySession.set(sessionId, turnKey)
    const isStillValid = (): boolean =>
      tokenBySession.get(sessionId) === token &&
      nativeChatUsesPromptSuggestionFallback(deps.getSettings()) &&
      deps.isWanted(sessionId)

    try {
      const workspace = await deps.resolveWorkspace(summary.workspaceId)
      if (!isStillValid() || workspace.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
        return
      }
      const currentSettings = deps.getSettings()
      const recipe = resolveSourceControlActionRecipe({
        settings: currentSettings,
        actionId: 'promptSuggestion'
      })
      const source = normalizeSourceControlAiSettings(
        currentSettings.sourceControlAi,
        currentSettings.commitMessageAi
      )
      const useChatAgent = !recipe.agentId && !recipe.agentArgs?.trim()
      const context: PromptSuggestionContext = { lastUserPrompt, lastAssistantMessage }

      let raw: string | null = null
      let wasCanceled = false
      if (useChatAgent && (record.provider === 'antigravity' || record.provider === 'grok')) {
        raw = await deps.generateWithAdapter({
          agent: record.provider,
          accountHome: record.accountHome,
          prompt: renderPromptSuggestionPrompt(context, recipe),
          shouldExecute: isStillValid
        })
      } else if (!useChatAgent || !HISTORY_SAVING_CHAT_AGENTS.has(record.provider)) {
        const { resolveCommitMessageSettings } =
          await import('../../../text-generation/commit-message-text-generation')
        const effectiveSettings = useChatAgent
          ? {
              ...currentSettings,
              sourceControlAi: {
                ...source,
                actions: {
                  ...source.actions,
                  promptSuggestion: normalizeSourceControlActionRecipe({
                    ...recipe,
                    agentId: record.provider
                  })
                }
              }
            }
          : currentSettings
        const resolved = resolveCommitMessageSettings(
          effectiveSettings,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          'promptSuggestion',
          null
        )
        if (!resolved.ok) {
          return
        }
        const target = await deps.resolveTarget(
          { worktreeId: summary.workspaceId, cwd: workspace.path },
          resolved.params.agentId
        )
        if (!target || !isStillValid()) {
          return
        }
        const textResult = await deps.generateWithTextAgent({
          context,
          params: resolved.params,
          target,
          shouldExecute: isStillValid
        })
        const normalized =
          textResult !== null && typeof textResult === 'object'
            ? textResult
            : { suggestion: textResult, canceled: false }
        raw = normalized.suggestion
        wasCanceled = Boolean(normalized.canceled)
      } else {
        // Chat agents without safe adapter generation record completion to avoid idle re-checks.
        completedTurnBySession.set(sessionId, turnKey)
        return
      }

      if (!isStillValid() || wasCanceled) {
        return
      }
      completedTurnBySession.set(sessionId, turnKey)
      const text = raw === null ? null : sanitizeGeneratedPromptSuggestion(raw)
      if (text) {
        deps.publish(sessionId, { id: `fallback:${sessionId}:${token}`, text })
      }
    } catch (error) {
      deps.onWarn?.('Prompt suggestion fallback failed', { sessionId, error })
    } finally {
      if (
        inFlightTurnBySession.get(sessionId) === turnKey &&
        tokenBySession.get(sessionId) === token
      ) {
        inFlightTurnBySession.delete(sessionId)
      }
    }
  }

  return {
    observeStatus,

    interestChanged(sessionId: string, wanted: boolean): void {
      if (!wanted) {
        bumpToken(sessionId)
        return
      }
      const unread = unreadSummaryBySession.get(sessionId)
      if (unread) {
        unreadSummaryBySession.delete(sessionId)
        void observeStatus(unread)
      }
    },

    close(sessionId: string): void {
      bumpToken(sessionId)
      completedTurnBySession.delete(sessionId)
      turnSequenceBySession.delete(sessionId)
      unreadSummaryBySession.delete(sessionId)
    }
  }
}

export function createStructuredPromptSuggestionFallback(
  getSettings: PromptSuggestionFallbackDeps['getSettings'],
  runtime: {
    resolveWorkspace: PromptSuggestionFallbackDeps['resolveWorkspace']
    getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
    isBotHome?: (workspaceId: string) => boolean
  },
  logger: StructuredAgentSessionLogger
) {
  return createPromptSuggestionFallbackController({
    getSettings,
    getRecord: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) ?? undefined,
    isBotHome: runtime.isBotHome,
    isWanted: (sessionId) =>
      getStructuredAgentSessionHost()?.promptSuggestions.isWanted(sessionId) ?? false,
    publish: (sessionId, suggestion) =>
      getStructuredAgentSessionHost()?.promptSuggestions.publish(sessionId, suggestion),
    resolveWorkspace: runtime.resolveWorkspace,
    resolveTarget: (workspace, agentId) =>
      resolveGenerationTarget(workspace, agentId, {
        getAgentEnvResolvers: runtime.getAgentEnvResolvers,
        getGenerationRuntime: () => ({ kind: 'host' })
      }),
    generateWithAdapter: async (input) => {
      const generateText = getStructuredAgentSessionHost()?.deps.adapter.generateText
      return generateText ? generateText(input) : null
    },
    generateWithTextAgent: async (input) => {
      const result = await generatePromptSuggestion(input)
      if (result.success) {
        return { suggestion: result.suggestion }
      }
      if (!result.canceled) {
        logger.warn('Prompt suggestion generation failed', {
          scope: 'prompt-suggestion',
          error: result.error
        })
      }
      return { suggestion: null, canceled: result.canceled }
    },
    onWarn: (message, context) => logger.warn(message, { scope: 'prompt-suggestion', ...context })
  })
}
