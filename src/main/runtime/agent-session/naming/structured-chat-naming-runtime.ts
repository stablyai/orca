import type { Bot } from '../../../../shared/bot-types'
import { botHomeOfSession } from '../../../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { normalizeSourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { resolveSourceControlActionRecipe } from '../../../../shared/source-control/ai/source-control-ai-operation-policy'
import { normalizeSourceControlActionRecipe } from '../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import {
  renderConversationNamePrompt,
  sanitizeGeneratedConversationName
} from '../../../../shared/source-control/ai/generation/conversation-name-generation'
import { normalizeAgentModelOptionChoices } from '../../../../shared/agent-launch/choices/agent-launch-choices'
import { chatNamingAgentTarget } from './structured-chat-naming-agent-launch'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { chatNamingFailure } from '../../../../shared/text-generation/chat-naming-failure-copy'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { CommitMessageAgentEnvironmentResolvers } from '../../../text-generation/execution/commit-message-agent-environment'
import {
  canChatAgentGenerateName,
  usesChatAgentForNaming
} from '../../../native-chat/conversation-naming/structured-chat-automatic-generation'
import type { StructuredChatNamingDeps } from '../../../native-chat/conversation-naming/structured-chat-naming-types'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../shared/source-control/ai/generation/commit-message-host-key'
import type { resolveCommitMessageSettings as resolveTextGenerationParams } from '../../../text-generation/commit-message-text-generation'
import { resolveGenerationTarget } from '../../../agent-hooks/first-work/first-work-generation-target'

type StructuredChatNamingRuntime = {
  resolveWorkspace: (
    workspaceId: string
  ) => Promise<{ path: string; executionHostId: ExecutionHostId }>
  resolveNamingEnvironment: (agent: string) => Promise<Record<string, string>>
  getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
  workerTaskTitle: StructuredChatNamingDeps['workerTaskTitle']
  isWorkerChat?: StructuredChatNamingDeps['isWorkerChat']
  retitleOpenTab: StructuredChatNamingDeps['onNamed']
}

export function structuredChatNamingDeps(
  getStore: () => {
    getBots?: () => readonly Bot[]
    getSettings: () => Parameters<typeof resolveTextGenerationParams>[0] &
      AgentLaunchProfileSettings &
      ReturnType<StructuredChatNamingDeps['getSettings']> &
      Pick<GlobalSettings, 'antigravityChatNaming'>
  },
  runtime: StructuredChatNamingRuntime,
  logger: StructuredAgentSessionLogger
): StructuredChatNamingDeps {
  return {
    getStore: () => getStructuredAgentSessionHost()?.deps.store ?? null,
    getSettings: () => getStore().getSettings(),
    readFirstPrompt: async (sessionId, hostStartedAt) => {
      const host = getStructuredAgentSessionHost()
      return host ? host.namingPrompt(sessionId, hostStartedAt) : ''
    },
    readJournalFirstPrompt: async (sessionId) => {
      const host = getStructuredAgentSessionHost()
      return host ? host.namingPrompt(sessionId) : ''
    },
    workerTaskTitle: runtime.workerTaskTitle,
    isWorkerChat: runtime.isWorkerChat,
    isBotHomeChat: (record) => {
      const bot = botOfHomeWorkspace(getStore().getBots?.() ?? [], record.location.workspaceId)
      return bot
        ? botHomeOfSession(bot, record.sessionId, createChatOrcaSessionIdResolver()) !== null
        : false
    },
    generate: async (record, firstPrompt, shouldExecute) => {
      // Unsupported execution contexts keep the seed regardless of native naming settings.
      if (record.location.wslDistro !== null) {
        return null
      }
      const workspace = await runtime.resolveWorkspace(record.location.workspaceId)
      if (workspace.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
        return null
      }
      const current = getStore().getSettings()
      const source = normalizeSourceControlAiSettings(
        current.sourceControlAi,
        current.commitMessageAi
      )
      const recipe = resolveSourceControlActionRecipe({
        settings: current,
        actionId: 'conversationName'
      })
      const useChatAgent = usesChatAgentForNaming(recipe)
      const log = { scope: 'conversation-name', sessionId: record.sessionId }
      if (useChatAgent && !canChatAgentGenerateName(record.provider, current)) {
        return null
      }
      // agy names a chat by sending Orca's prompt on the chat's sign-in, so only once opted in.
      const agyNamingAllowed = (): boolean =>
        getStore().getSettings().antigravityChatNaming === true
      if (useChatAgent && (record.provider === 'grok' || record.provider === 'antigravity')) {
        const generateText = getStructuredAgentSessionHost()?.deps.adapter.generateText
        try {
          if (!generateText) {
            throw new Error('Native naming is unavailable')
          }
          if (!recipe.commandInputTemplate?.trim()) {
            throw new Error('Chat name template is empty')
          }
          const output = await generateText({
            agent: record.provider,
            accountHome: record.accountHome,
            prompt: renderConversationNamePrompt({ firstPrompt }, recipe),
            // Turning it off stops a run that hasn't sent its prompt yet.
            shouldExecute:
              record.provider === 'antigravity'
                ? () => agyNamingAllowed() && shouldExecute?.() !== false
                : shouldExecute
          })
          if (output === null) {
            return null
          }
          const name = sanitizeGeneratedConversationName(output)
          if (name) {
            return { name }
          }
          throw new Error('The naming agent returned an empty title')
        } catch (error) {
          logger.warn('Native chat naming failed', { ...log, error })
          return chatNamingFailure(record.provider === 'grok' ? 'grokFailed' : 'antigravityFailed')
        }
      }
      const {
        generateConversationNameFromContext,
        resolveCommitMessageSettings: resolveTextGenerationParams
      } = await import('../../../text-generation/commit-message-text-generation')
      const settings = resolveTextGenerationParams(
        useChatAgent
          ? {
              ...current,
              sourceControlAi: {
                ...source,
                actions: {
                  ...source.actions,
                  conversationName: normalizeSourceControlActionRecipe({
                    ...recipe,
                    agentId: record.provider
                  })
                }
              }
            }
          : current,
        LOCAL_COMMIT_MESSAGE_HOST_KEY,
        'conversationName',
        null
      )
      if (!settings.ok) {
        logger.warn(settings.error, log)
        return { error: settings.error }
      }
      const target = useChatAgent
        ? await chatNamingAgentTarget(
            record,
            workspace.path,
            runtime.resolveNamingEnvironment,
            current
          )
        : await resolveGenerationTarget(
            { worktreeId: record.location.workspaceId, cwd: workspace.path },
            settings.params.agentId,
            // WSL sessions returned above; a host session names on the host, with the host account.
            {
              getAgentEnvResolvers: runtime.getAgentEnvResolvers,
              getGenerationRuntime: () => ({ kind: 'host' })
            }
          )
      if (!target) {
        const failure = chatNamingFailure('noAgentAvailable')
        logger.warn(failure.error, log)
        return failure
      }
      const params = settings.params
      const followCodexChat =
        useChatAgent && params.agentId === 'codex' && params.usesOrcaDefaultModel
      const model = followCodexChat
        ? record.options?.model?.trim() ||
          normalizeAgentModelOptionChoices(current.agentLaunchChoices?.codex)?.model
        : undefined
      const savedEffort = model
        ? (source.modelOverridesByOperation?.conversationName?.selectedThinkingByModel?.[model] ??
          source.selectedThinkingByModel[model] ??
          current.commitMessageAi?.selectedThinkingByModel?.[model])
        : undefined
      const result = await generateConversationNameFromContext(
        { firstPrompt },
        followCodexChat
          ? {
              ...params,
              model: model ?? params.model,
              usesOrcaDefaultModel: undefined,
              useConfiguredCodexModel: model === undefined,
              thinkingLevel:
                model === params.model && savedEffort === params.thinkingLevel
                  ? savedEffort
                  : undefined
            }
          : params,
        target,
        shouldExecute
      )
      if (result.success) {
        return { name: result.name }
      }
      logger.warn(result.error, log)
      return result.canceled
        ? null
        : { error: result.error, errorCode: result.errorCode, failureOutput: result.failureOutput }
    },
    onNamed: (workspaceId, sessionId) => {
      try {
        // Lists that show the chat without its tab, a closed one too, learn the name from the feed.
        getStructuredAgentSessionHost()?.publishConversationName(sessionId)
      } catch (error) {
        logger.warn('Chat name publication failed', {
          scope: 'conversation-name',
          sessionId,
          error
        })
      }
      runtime.retitleOpenTab(workspaceId, sessionId)
    },
    logger
  }
}
