import { retitleOpenTab, type RetitleOpenTab } from './conversation-tab-title-batch'
import type { Bot } from '../../../../shared/bot-types'
import {
  BOT_HOME_NAME,
  botHomeOfSession,
  legacyTeammateHomeNames
} from '../../../../shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '../../../../shared/bots/workspaces/bot-homes'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { normalizeSourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { resolveSourceControlAiForOperation } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import { resolveSourceControlActionRecipe } from '../../../../shared/source-control/ai/source-control-ai-operation-policy'
import { normalizeSourceControlActionRecipe } from '../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import {
  renderConversationNamePrompt,
  sanitizeGeneratedConversationName
} from '../../../../shared/source-control/ai/generation/conversation-name-generation'
import { chatAgentNamingPath } from '../../../../shared/source-control/ai/generation/chat-agent-naming-path'
import { chatNamingAgentTarget } from './structured-chat-naming-agent-launch'
import { acpLaunchSpecFor } from '../../../agent-acp/acp-launch-registry'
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
import type {
  ChosenSessionAccount,
  ChosenSessionAccounts
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-chosen-account'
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
  retitleOpenTab: RetitleOpenTab
  chosenAccounts?: ChosenSessionAccounts
}

type StructuredChatNamingSettings = Parameters<typeof resolveTextGenerationParams>[0] &
  AgentLaunchProfileSettings &
  ReturnType<StructuredChatNamingDeps['getSettings']> &
  Pick<GlobalSettings, 'antigravityChatNaming'>

function canRegenerateConversationName(
  record: Parameters<NonNullable<StructuredChatNamingDeps['canGenerate']>>[0],
  current: StructuredChatNamingSettings
): boolean {
  if (record.location.wslDistro !== null) {
    return false
  }
  const recipe = resolveSourceControlActionRecipe({
    settings: current,
    actionId: 'conversationName'
  })
  if (usesChatAgentForNaming(recipe)) {
    return !(
      acpLaunchSpecFor(record.provider)?.custom === true ||
      !canChatAgentGenerateName(record.provider, current)
    )
  }
  return resolveSourceControlAiForOperation({
    settings: current,
    operation: 'conversationName',
    discoveryHostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY
  }).ok
}

export function structuredChatNamingDeps(
  getStore: () => {
    getBots: () => readonly Bot[]
    getSettings: () => StructuredChatNamingSettings
  },
  runtime: StructuredChatNamingRuntime,
  logger: StructuredAgentSessionLogger
): StructuredChatNamingDeps {
  const project: RetitleOpenTab = (workspaceId, sessions) => {
    try {
      runtime.retitleOpenTab(workspaceId, sessions)
    } catch (error) {
      logger.warn('Chat tab title publication failed', {
        scope: 'conversation-name',
        workspaceId,
        error
      })
    }
  }
  return {
    getStore: () => getStructuredAgentSessionHost()?.deps.store ?? null,
    getSettings: () => getStore().getSettings(),
    readFirstPrompt: async (sessionId, hostStartedAt) => {
      const host = getStructuredAgentSessionHost()
      return host ? host.reads.namingPrompt(sessionId, hostStartedAt) : ''
    },
    readJournalFirstPrompt: async (sessionId) => {
      const host = getStructuredAgentSessionHost()
      return host ? host.reads.namingPrompt(sessionId) : ''
    },
    readOwnTitle: async (sessionId) =>
      (await getStructuredAgentSessionHost()?.deps.adapter.readOwnTitle?.(sessionId)) ?? null,
    workerTaskTitle: runtime.workerTaskTitle,
    isWorkerChat: runtime.isWorkerChat,
    isBotHomeChat: (record) => {
      const bots = getStore().getBots?.()
      const bot = bots ? botOfHomeWorkspace(bots, record.location.workspaceId) : null
      return bot
        ? botHomeOfSession(bot, record.sessionId, createChatOrcaSessionIdResolver()) !== null
        : false
    },
    isBotHomeName: (record, name) => {
      const bot = botOfHomeWorkspace(getStore().getBots(), record.location.workspaceId)
      return (
        bot !== null &&
        (name === BOT_HOME_NAME ||
          (bot.shares ?? []).some(
            (share) =>
              share.kind === 'account' && legacyTeammateHomeNames(bot, share).includes(name)
          ))
      )
    },
    canGenerate: (record) => canRegenerateConversationName(record, getStore().getSettings()),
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
      // Check against the post-await recipe so mid-resolution settings flips cannot run skipped providers.
      if (
        useChatAgent &&
        (acpLaunchSpecFor(record.provider)?.custom === true ||
          !canChatAgentGenerateName(record.provider, current))
      ) {
        return null
      }
      const { chosenAccounts } = runtime
      let chosen: ChosenSessionAccount | null = null
      try {
        chosen = (useChatAgent && (await chosenAccounts?.resolve(record))) || null
      } catch {
        // Its bot's account can't be used, and the prompt must not go to another one.
        return null
      }
      const chosenHome = chosen?.home
      // The owner may choose another account at any point before the prompt goes out.
      const accountUnchanged = (): boolean =>
        !useChatAgent || (chosen ? chosen.current() : chosenAccounts?.pins(record) !== true)
      const mayExecute = (): boolean => accountUnchanged() && shouldExecute?.() !== false
      if (!accountUnchanged()) {
        return null
      }
      // agy names a chat by sending Orca's prompt on the chat's sign-in, so only once opted in.
      const agyNamingAllowed = (): boolean =>
        getStore().getSettings().antigravityChatNaming === true
      if (useChatAgent && chatAgentNamingPath(record.provider) === 'native') {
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
            accountHome: chosenHome ?? record.accountHome,
            prompt: renderConversationNamePrompt({ firstPrompt }, recipe),
            // Turning it off stops a run that hasn't sent its prompt yet.
            shouldExecute:
              record.provider === 'antigravity'
                ? () => agyNamingAllowed() && mayExecute()
                : mayExecute
          })
          if (output === null) {
            return null
          }
          const name = sanitizeGeneratedConversationName(output)
          if (name) {
            return { name }
          }
          return chatNamingFailure('chatNameEmptyAfterSanitization')
        } catch {
          // An agent exit's message is its stderr, so only this fixed line is logged; the person
          // sees the fixed native failure copy, without that stderr.
          logger.warn('Native chat naming failed', { scope: 'conversation-name' })
          return chatNamingFailure(
            record.provider === 'grok'
              ? 'grokFailed'
              : record.provider === 'antigravity'
                ? 'antigravityFailed'
                : 'agentNotRun'
          )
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
            current,
            chosenHome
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
      if (!target && chosenHome) {
        return null
      }
      if (!target) {
        const failure = chatNamingFailure('noAgentAvailable')
        logger.warn(failure.error, log)
        return failure
      }
      const result = await generateConversationNameFromContext(
        { firstPrompt },
        settings.params,
        { ...target, laneId: record.sessionId },
        mayExecute
      )
      if (result.success) {
        return { name: result.name }
      }
      if (result.canceled) {
        return null
      }
      // The error can quote the agent's stderr, so it stays out of the log. The person sees it
      // only when this is the final, still-current attempt and its output is still retained.
      logger.warn('Chat name generation returned a failure', { scope: 'conversation-name' })
      return {
        error: result.error,
        errorCode: result.errorCode,
        failureOutput: result.failureOutput
      }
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
      retitleOpenTab(project, workspaceId, sessionId)
    },
    logger
  }
}
